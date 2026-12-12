import { ModelTasks } from "./models/tasks.js";
import { PluginManager } from "./plugins/manager.js";
import { access } from "node:fs/promises";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { RequestHandler } from "express";
import { FsStorage } from "./storage/fs-storage.js";
import { SqliteStorage } from "./storage/sqlite-storage.js";
import type { WorkspaceStorage } from "./storage/workspace-storage.js";
import { CanvasSession } from "./canvas/session.js";
import { createCanvasHttpApp, mountEventSockets, type UserContext } from "./server/http.js";
import { createUserRepository } from "./server/users.js";
import { createCreditService, type CreditService } from "./credits/credits.js";
import { reconcileBalances } from "./credits/reconcile.js";
import { loadSystemChannels, saveSystemChannels } from "./models/system-channels.js";
import { mountAdminChannels } from "./server/admin-channels.js";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { AuthOptions } from "./server/auth.js";
import { createStaticWeb } from "./server/web.js";
import type { ServerConfig } from "./config.js";
import { logger } from "./utils/logger.js";

export type WebHost = { middleware: RequestHandler; close: () => Promise<void> };
export type LocalWeb = { directory: string } | { create: (http: Server) => Promise<WebHost> };

export async function startLocalServer(options: { dataDirectory: string; web: LocalWeb; port: number; host?: string; auth?: AuthOptions; skipThirdPartyPlugins?: boolean; mcp?: ServerConfig["mcp"] }) {
    if ("directory" in options.web) await access(path.join(options.web.directory, "index.html"));

    // 存储后端：默认文件系统（本地 CLI 与现有部署），CANVAS_STORAGE=sqlite 切到数据库。
    const db = process.env.CANVAS_STORAGE === "sqlite" ? SqliteStorage.openDatabase(options.dataDirectory) : undefined;
    const users = db ? createUserRepository(db) : undefined;
    // 有数据库 + 有认证配置 = 多用户模式；否则是单工作区（本地 CLI 或单用户 SQLite）。
    const multiUser = Boolean(db && users && options.auth);

    // 多用户下每个用户一份 storage/plugins/tasks；单工作区固定一份。
    const storages = new Map<string, WorkspaceStorage>();
    const contexts = new Map<string, Promise<UserContext>>();
    // 注册赠送积分：默认 10，可用 SIGNUP_CREDITS 调整。
    const signupCredits = Number(process.env.SIGNUP_CREDITS ?? 10);
    // 系统渠道在启动时读一次，管理员保存后原地更新；getter 保证已创建的实例也能读到新值。
    let systemChannels: ModelChannel[] = [];
    const systemChannelsOf = () => systemChannels;
    const credits = new Map<string, CreditService>();
    const creditsOf = (userId: string): CreditService | undefined => {
        if (!db) return undefined;
        const cached = credits.get(userId);
        if (cached) return cached;
        const created = createCreditService(db, userId);
        credits.set(userId, created);
        return created;
    };
    const ownerId = process.env.CANVAS_OWNER_ID ?? "default";
    let shared: { storage: WorkspaceStorage; plugins: PluginManager; tasks: ModelTasks } | undefined;

    const storageOf = (userId: string): WorkspaceStorage => {
        const cached = storages.get(userId);
        if (cached) return cached;
        const created = db
            ? SqliteStorage.open({ db, dataDirectory: options.dataDirectory, ownerId: userId })
            : shared!.storage;
        storages.set(userId, created);
        return created;
    };

    const contextFor = async (userId: string): Promise<UserContext> => {
        if (!multiUser) return shared!;
        const cached = contexts.get(userId);
        if (cached) return cached;
        const pending = (async () => {
            const storage = storageOf(userId);
            const plugins = new PluginManager(storage, options.skipThirdPartyPlugins);
            const tasks = new ModelTasks(storage, creditsOf(userId)?.billing(), systemChannelsOf);
            await tasks.ready;
            return { storage, plugins, tasks };
        })();
        contexts.set(userId, pending);
        return pending;
    };

    const config: ServerConfig = { url: `http://127.0.0.1:${options.port}`, mcp: options.mcp };
    const http = createServer();
    let web: WebHost | undefined;
    let stopping: Promise<void> | undefined;
    // 每小时对一次账：余额是缓存，流水才是真相。
    const reconcileTimer = db ? setInterval(() => {
        try {
            for (const drift of reconcileBalances(db)) logger.warn("积分余额与流水不一致，已按流水修正", drift);
        } catch (error) {
            logger.error("积分对账失败", { error });
        }
    }, 60 * 60_000) : undefined;
    reconcileTimer?.unref();

    const shutdownContexts = async () => {
        const pending = [...contexts.values()];
        for (const item of pending) {
            const context = await item.catch(() => null);
            if (!context) continue;
            try { await context.tasks.close(); } catch (error) { logger.error("关闭任务失败", { error }); }
            try { await context.plugins.close(); } catch (error) { logger.error("关闭插件失败", { error }); }
        }
    };

    const close = () => stopping ??= (async () => {
        if (reconcileTimer) clearInterval(reconcileTimer);
        const closed = new Promise<void>((resolve) => http.close(() => resolve()));
        try {
            try {
                if (shared) {
                    try { await shared.tasks.close(); } catch (error) { logger.error("关闭任务失败", { error }); }
                    try { await shared.plugins.close(); } catch (error) { logger.error("关闭插件失败", { error }); }
                } else {
                    await shutdownContexts();
                }
            } finally {
                try {
                    const results = await Promise.allSettled([...storages.values(), ...(shared ? [shared.storage] : [])].map((storage) => storage.close()));
                    db?.close();
                    const webResult = await Promise.allSettled([web?.close()]);
                    for (const result of [...results, ...webResult]) if (result.status === "rejected") throw result.reason;
                } finally {
                    http.closeAllConnections();
                }
            }
        } finally {
            await closed;
        }
    })();

    try {
        systemChannels = await loadSystemChannels(options.dataDirectory);
        if (!multiUser) {
            const storage = db
                ? SqliteStorage.open({ db, dataDirectory: options.dataDirectory, ownerId })
                : await FsStorage.open(options.dataDirectory);
            const plugins = new PluginManager(storage, options.skipThirdPartyPlugins);
            const tasks = new ModelTasks(storage);
            await tasks.ready;
            shared = { storage, plugins, tasks };
        }
        const middleware = "directory" in options.web ? createStaticWeb(options.web.directory) : (web = await options.web.create(http)).middleware;
        const session = new CanvasSession();
        const sessions = new Map<string, CanvasSession>();
        const sessionOf = (userId: string) => {
            const cached = sessions.get(userId);
            if (cached) return cached;
            const created = new CanvasSession();
            sessions.set(userId, created);
            return created;
        };
        const app = createCanvasHttpApp(config, session, {
            contextFor,
            sessionFor: multiUser ? sessionOf : undefined,
            users: multiUser ? users : undefined,
            onUserRegistered: multiUser ? (user) => {
                if (!Number.isFinite(signupCredits) || signupCredits <= 0) return;
                creditsOf(user.id)?.grant(signupCredits, "signup_bonus", user.id, `signup:${user.id}`);
            } : undefined,
            creditsFor: multiUser ? (userId) => creditsOf(userId) : undefined,
            database: multiUser ? db : undefined,
            dataDirectory: multiUser ? options.dataDirectory : undefined,
            storageFor: multiUser ? storageOf : undefined,
            systemChannels: systemChannelsOf,
            mountExtra: multiUser ? (target) => mountAdminChannels(target, {
                current: systemChannelsOf,
                save: async (channels) => {
                    await saveSystemChannels(options.dataDirectory, channels);
                    // 原地替换：已经创建的 ModelTasks 通过 getter 也能读到新渠道。
                    systemChannels = channels;
                },
                actorOf: (req) => (req as { user?: import("./server/users.js").StoredUser }).user,
                database: db,
            }) : undefined,
            web: middleware,
            auth: options.auth,
        });
        http.on("request", app);
        mountEventSockets(http, session, (userId) => storageOf(userId ?? ownerId), multiUser ? users : undefined, options.auth, multiUser ? sessionOf : undefined);
        await new Promise<void>((resolve, reject) => {
            http.once("error", reject);
            http.listen(options.port, options.host ?? "127.0.0.1", () => { http.off("error", reject); resolve(); });
        });
        config.url = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
    } catch (error) {
        try { await close(); } finally { throw error; }
    }
    return { url: config.url, close };
}
