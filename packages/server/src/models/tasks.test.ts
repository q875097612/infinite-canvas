import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ModelAsset } from "@infinite-canvas/shared/model-http";
import { FsStorage } from "../storage/fs-storage.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository } from "../server/users.js";
import { createCreditService } from "../credits/credits.js";
import { ModelTasks } from "./tasks.js";

const asset: ModelAsset = { collection: "images", key: "a", mimeType: "image/png" };

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-tasks-"));
    const storage = await FsStorage.open(directory);
    const db = SqliteStorage.openDatabase(path.join(directory, "db"));
    const user = createUserRepository(db).create({ username: "tester", passwordHash: "x" })!;
    const credits = createCreditService(db, user.id);
    credits.grant(10, "signup_bonus");
    t.after(async () => { db.close(); await storage.close(); await rm(directory, { recursive: true, force: true }); });
    return { storage, credits, billing: credits.billing() };
}

function task(taskId: string, status: "running" | "completed", updatedAt: number, result?: ModelAsset[]) {
    return { snapshot: { taskId, action: "image" as const, status, model: "img", createdAt: updatedAt, updatedAt, revision: taskId, result }, fingerprint: taskId };
}

test("看门狗：任务已成功但没结算，按结果补扣", async (t) => {
    const { storage, credits, billing } = await fixture(t);
    await storage.save("task", "t1", task("t1", "completed", Date.now(), [asset, asset]), "test");
    billing.reserve("t1", 3, "ch", "img");
    assert.equal(credits.available(), 7);

    const tasks = new ModelTasks(storage, billing);
    t.after(() => tasks.close());
    await tasks.ready;
    await tasks.sweep();

    assert.deepEqual([credits.balance(), credits.available()], [4, 4]);
});

test("看门狗：卡住的运行中任务标记中断并退回预占", async (t) => {
    const { storage, credits, billing } = await fixture(t);
    await storage.save("task", "t2", task("t2", "running", Date.now() - 31 * 60_000), "test");
    billing.reserve("t2", 6, "ch", "img");
    assert.equal(credits.available(), 4);

    const tasks = new ModelTasks(storage, billing);
    t.after(() => tasks.close());
    await tasks.ready;
    await tasks.sweep();

    assert.deepEqual([credits.balance(), credits.available()], [10, 10]);
    const record = await storage.read<{ snapshot: { status: string } }>("task", "t2");
    assert.equal(record?.value?.snapshot.status, "interrupted");
});

test("看门狗：刚更新过的运行中任务不动它", async (t) => {
    const { storage, credits, billing } = await fixture(t);
    // restore 会把启动前遗留的 running 当成孤儿处理，所以先建实例再模拟"正在跑的新鲜任务"。
    const tasks = new ModelTasks(storage, billing);
    t.after(() => tasks.close());
    await tasks.ready;
    await storage.save("task", "t3", task("t3", "running", Date.now()), "test");
    billing.reserve("t3", 6, "ch", "img");

    await tasks.sweep();

    // 预占仍然有效：任务可能只是上游慢
    assert.equal(credits.available(), 4);
    const record = await storage.read<{ snapshot: { status: string } }>("task", "t3");
    assert.equal(record?.value?.snapshot.status, "running");
});

test("并发上限：进行中的任务达到上限后拒绝新提交", async (t) => {
    const { storage, billing } = await fixture(t);
    process.env.MODEL_CONCURRENCY_LIMIT = "2";
    t.after(() => { delete process.env.MODEL_CONCURRENCY_LIMIT; });
    billing.reserve("busy1", 1, "ch", "img");
    billing.reserve("busy2", 1, "ch", "img");

    const tasks = new ModelTasks(storage, billing);
    t.after(() => tasks.close());
    await tasks.ready;
    await assert.rejects(
        tasks.submit("t_new", { action: "image", call: { groupId: "g", model: "img", scriptId: "s", script: "", systemPrompt: "", reasoningEffort: "auto" }, prompt: "x" }),
        { code: "MODEL_CONCURRENCY_LIMIT" },
    );
    // 没到上限的单用户可以继续提交（这里只验证错误码，不真的跑生成）。
    assert.equal(billing.running(), 2);
});
