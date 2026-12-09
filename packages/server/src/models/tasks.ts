import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ModelExecutionError, type LocalModelRequest, type ModelTaskTarget, type ModelTask, type ModelErrorCode } from "@infinite-canvas/shared/model-http";
import type { ModelCallUpstream } from "@infinite-canvas/shared/model-calls";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { WorkspaceStorage } from "../storage/workspace-storage.js";
import { logger } from "../utils/logger.js";
import { toModelError } from "@infinite-canvas/model-runtime/execute";
import { executeModel, type RemoteVideo } from "./execute.js";
import { findChannelGroup } from "./channels.js";
import type { TaskBilling } from "../credits/credits.js";

type TaskRecord = { snapshot: ModelTask; fingerprint: string; remote?: RemoteVideo };
type Worker = { controller: AbortController; started: Promise<void>; done: Promise<void> };

/** 超过 30 分钟没有进展且没有 worker 在跑，视为卡死。 */
const STALE_TASK_MS = 30 * 60_000;
const STALE_SWEEP_INTERVAL_MS = 10 * 60_000;

/** 一次请求实际产出的数量：批量图片是数组，文本/视频算一次。 */
function deliveredCount(result: unknown): number {
    return Array.isArray(result) ? result.length : 1;
}

/** 页面展示用的错误码与模型服务说明。 */
export function modelErrorInfo(error: unknown): { code: ModelErrorCode; message?: string } {
    const mapped = toModelError(error);
    const { code, detail } = mapped instanceof ModelExecutionError ? mapped : new ModelExecutionError("MODEL_FAILED");
    logger.warn("Model execution failed", { name: error instanceof Error ? error.name : "Error", code });
    return { code, message: detail };
}

export class ModelTasks {
    private workers = new Map<string, Worker>();
    private opening = new Map<string, Promise<ModelTask>>();
    private closing = false;
    private writeFailures = new Set<string>();
    private observers = new Map<string, Set<() => void>>();
    private readonly watchdog: NodeJS.Timeout;
    readonly ready: Promise<void>;

    constructor(private storage: WorkspaceStorage, private billing?: TaskBilling, private systemChannels: () => ModelChannel[] = () => []) {
        this.ready = this.restore();
        // 预占依赖任务状态：进程崩溃、上游无响应时状态会一直停在 running，
        // 额度就永久占着。定时把停滞任务收尾，别让用户看着"可用积分"越来越少。
        this.watchdog = setInterval(() => { void this.sweep(); }, STALE_SWEEP_INTERVAL_MS);
        this.watchdog.unref?.();
    }

    private async restore() {
        for (const row of await this.storage.list("task")) {
            const record = row.value as TaskRecord;
            const { status, code } = record.snapshot;
            if (record.remote && !record.remote.channelFingerprint && (status === "running" || status === "paused")) {
                if (status !== "paused" || code !== "MODEL_LOCAL_VIDEO_CONNECTION_UNVERIFIED") await this.storage.save("task", row.key, { ...record, snapshot: { ...record.snapshot, status: "paused", code: "MODEL_LOCAL_VIDEO_CONNECTION_UNVERIFIED", updatedAt: Date.now(), revision: randomUUID() } }, "models");
                continue;
            }
            if (record.snapshot.status !== "running") continue;
            if (record.remote) this.launch(record);
            else {
                // 进程重启后这类任务已经无人接管，预占额度要退回，否则余额一直被占着。
                this.billing?.release(record.snapshot.taskId);
                await this.storage.save("task", row.key, { ...record, snapshot: { ...record.snapshot, status: "interrupted", code: "MODEL_TASK_INTERRUPTED", updatedAt: Date.now(), revision: randomUUID() } }, "models");
            }
        }
    }

    /**
     * 把计费状态对齐到任务真实状态：
     * - 已成功但没结算（进程恰好在保存与结算之间退出）→ 按结果补结算
     * - 已失败/取消/中断 → 释放预占
     * - 长时间没有进展且没有 worker 在跑 → 标记中断并释放
     *
     * 定时器每 10 分钟调一次；启动与测试也可以直接调用。
     */
    async sweep() {
        if (this.closing || !this.billing) return;
        const cutoff = Date.now() - STALE_TASK_MS;
        for (const row of await this.storage.list("task")) {
            const record = row.value as TaskRecord;
            const { taskId, status } = record.snapshot;
            if (status === "completed") {
                this.billing.settle(taskId, deliveredCount(record.snapshot.result));
                continue;
            }
            if (status === "failed" || status === "cancelled" || status === "interrupted") {
                this.billing.release(taskId);
                continue;
            }
            if (status !== "running" || record.snapshot.updatedAt > cutoff || this.workers.has(taskId)) continue;
            await this.storage.save("task", row.key, { ...record, snapshot: { ...record.snapshot, status: "interrupted", code: "MODEL_TASK_INTERRUPTED", updatedAt: Date.now(), revision: randomUUID() } }, "models");
            this.billing.release(taskId);
        }
    }

    async submit(taskId: string, request: LocalModelRequest, target?: ModelTaskTarget): Promise<ModelTask> {
        await this.ready;
        if (this.closing) throw new ModelExecutionError("MODEL_UNAVAILABLE");
        if (request.action === "video-query") throw new ModelExecutionError("MODEL_CONFIG_MISSING");
        const fingerprint = createHash("sha256").update(JSON.stringify([request, target])).digest("hex");
        const opening = this.opening.get(taskId);
        if (opening) await opening;
        const action = request.action;
        const create = async () => {
            const existing = await this.storage.read<TaskRecord>("task", taskId);
            if (existing?.value) {
                if (existing.value.fingerprint !== fingerprint) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
                return existing.value.snapshot;
            }
            // 先占额度再跑：余额不足直接拒绝，避免并发提交一起通过检查。
            // 只有系统渠道计费；用户自带 Key 的渠道免费，也不做定价检查。
            if (this.billing) {
                // 用户级并发上限：预占挡住"超支"，但挡不住"开一堆任务把上游占满"。
                const limit = Number(process.env.MODEL_CONCURRENCY_LIMIT ?? 3);
                if (Number.isFinite(limit) && limit > 0 && this.billing.running() >= limit) throw new ModelExecutionError("MODEL_CONCURRENCY_LIMIT");
                let channelId = "";
                let source: "user" | "system" = "user";
                try {
                    const found = await findChannelGroup(this.storage, request.call.groupId, this.systemChannels());
                    channelId = found.channel.id;
                    source = found.source;
                } catch { /* 渠道不存在时交给执行阶段报 MODEL_CONFIG_MISSING */ }
                if (source === "system") {
                    const unit = this.billing.unitPrice(channelId, request.call.model);
                    if (unit === null) throw new ModelExecutionError("MODEL_PRICING_MISSING");
                    if (!this.billing.reserve(taskId, unit, channelId, request.call.model)) throw new ModelExecutionError("MODEL_CREDIT_INSUFFICIENT");
                }
            }
            const createdAt = Date.now();
            const snapshot: ModelTask = { taskId, action, status: "running", model: request.call.model, target, createdAt, updatedAt: createdAt, revision: randomUUID() };
            const record: TaskRecord = { snapshot, fingerprint };
            await this.storage.save("task", taskId, record, "models");
            this.launch(record, request);
            return snapshot;
        };
        const pending = create();
        this.opening.set(taskId, pending);
        try { return await pending; } finally { if (this.opening.get(taskId) === pending) this.opening.delete(taskId); }
    }

    private launch(record: TaskRecord, request?: LocalModelRequest) {
        const { taskId } = record.snapshot;
        const active = this.workers.get(taskId);
        if (active || this.closing) return active?.started;
        const controller = new AbortController();
        const { signal } = controller;
        const save = async (patch: Partial<ModelTask>) => {
            const snapshot = { ...record.snapshot, ...patch, updatedAt: Date.now(), revision: randomUUID() };
            await this.storage.save("task", taskId, { ...record, snapshot }, "models");
            record.snapshot = snapshot;
            for (const wake of this.observers.get(taskId) ?? []) wake();
        };
        const started = request ? Promise.resolve() : save({ status: "running", code: undefined, message: undefined });
        const run = async () => {
            let pendingWrite = Promise.resolve();
            let latestText = record.snapshot.text;
            // 只保存提交阶段的请求；后续查询按固定间隔重复，不写入任务记录。
            const upstream: ModelCallUpstream[] = [];
            const onText = (text: string) => {
                latestText = text;
                pendingWrite = pendingWrite.then(async () => {
                    if (latestText !== record.snapshot.text) await save({ text: latestText });
                });
                void pendingWrite.catch(() => {});
            };
            try {
                await started;
                if (request) {
                    const result = await executeModel(this.storage, request, signal, onText, { taskId, onUpstream: (entry) => upstream.push(entry), systemChannels: this.systemChannels });
                    await pendingWrite;
                    if (typeof result === "object" && "upstreamId" in result) {
                        record.remote = result;
                        await save({ upstream });
                    } else {
                        if (typeof result === "object" && "pending" in result) throw new ModelExecutionError("MODEL_RESULT_MISSING");
                        await save({ status: "completed", result, upstream });
                        this.billing?.settle(taskId, deliveredCount(result));
                        return;
                    }
                }
                const remote = record.remote!;
                for (let attempt = 0; attempt < 120; attempt++) {
                    signal.throwIfAborted();
                    const result = await executeModel(this.storage, { action: "video-query", call: remote.call }, signal, onText, { taskId, remote, systemChannels: this.systemChannels });
                    if (typeof result === "object" && "collection" in result) {
                        await save({ status: "completed", result });
                        this.billing?.settle(taskId, deliveredCount(result));
                        return;
                    }
                    if (attempt < 119) await delay(2500, undefined, { signal });
                }
                await save({ status: "paused", code: "MODEL_TASK_PAUSED" });
            } catch (error) {
                await pendingWrite.catch(() => {});
                if (signal.aborted) {
                    if (this.closing && record.remote) return;
                    await save(this.closing ? { status: "interrupted", code: "MODEL_TASK_INTERRUPTED" } : { status: "cancelled", code: "MODEL_TASK_CANCELLED" });
                    if (!this.closing) this.billing?.release(taskId);
                } else {
                    const { code, message } = modelErrorInfo(error);
                    const pauseCode = code === "MODEL_VIDEO_CONNECTION_CHANGED" || code === "MODEL_LOCAL_VIDEO_CONNECTION_UNVERIFIED" ? code : "MODEL_TASK_PAUSED";
                    const paused = Boolean(record.remote && code !== "MODEL_TASK_FAILED");
                    await save(paused ? { status: "paused", code: pauseCode, message: undefined } : { status: "failed", code, message, ...(request && { upstream }) });
                    // 暂停（视频结果还要继续查）保留预占；真正失败才退额度。
                    if (!paused) this.billing?.release(taskId);
                }
            }
        };
        const done = run().catch((error) => {
            this.writeFailures.add(taskId);
            for (const wake of this.observers.get(taskId) ?? []) wake();
            logger.error("Task could not be saved", { taskId, error });
        }).finally(() => this.workers.delete(taskId));
        this.workers.set(taskId, { controller, started, done });
        return started;
    }

    async read(taskId: string, after: string | undefined, signal: AbortSignal): Promise<ModelTask> {
        await this.ready;
        // 先订阅再读，终态即使恰好写在两者之间也不会漏掉。
        let wake!: () => void;
        const changed = new Promise<void>((resolve) => { wake = resolve; });
        const observers = this.observers.get(taskId) ?? new Set();
        this.observers.set(taskId, observers);
        observers.add(wake);
        signal.addEventListener("abort", wake, { once: true });
        try {
            signal.throwIfAborted();
            const row = await this.storage.read<TaskRecord>("task", taskId);
            if (!row?.value) throw new ModelExecutionError("MODEL_TASK_MISSING");
            if (this.writeFailures.has(taskId)) throw new ModelExecutionError("MODEL_UNAVAILABLE");
            const task = row.value.snapshot;
            if (task.status !== "running" || task.revision !== after) return task;
            await changed;
            signal.throwIfAborted();
            if (this.writeFailures.has(taskId)) throw new ModelExecutionError("MODEL_UNAVAILABLE");
            return (await this.storage.read<TaskRecord>("task", taskId))!.value!.snapshot;
        } finally {
            observers.delete(wake);
            if (!observers.size) this.observers.delete(taskId);
            signal.removeEventListener("abort", wake);
        }
    }

    async resume(taskId: string) {
        await this.ready;
        const row = await this.storage.read<TaskRecord>("task", taskId);
        if (!row?.value) throw new ModelExecutionError("MODEL_TASK_MISSING");
        if (row.value.snapshot.status === "paused" && row.value.remote?.channelFingerprint) {
            await this.workers.get(taskId)?.done;
            const latest = await this.storage.read<TaskRecord>("task", taskId);
            if (latest?.value?.snapshot.status === "paused") await this.launch(latest.value);
        }
    }

    async cancel(taskId: string) {
        await this.ready;
        await this.opening.get(taskId);
        const worker = this.workers.get(taskId);
        worker?.controller.abort();
        await worker?.done;
    }

    async close() {
        this.closing = true;
        clearInterval(this.watchdog);
        await this.ready;
        await Promise.allSettled(this.opening.values());
        for (const worker of this.workers.values()) worker.controller.abort();
        await Promise.allSettled([...this.workers.values()].map((worker) => worker.done));
    }
}
