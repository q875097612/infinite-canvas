import { ModelTasks } from "../models/tasks.js";
import type { PluginManager } from "../plugins/manager.js";
import { mountPlugins } from "./plugins.js";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { WorkspaceStorage } from "../storage/workspace-storage.js";
import { mountStorage, watchStorage } from "./storage.js";
import { mountModels } from "./models.js";
import { requestSignal } from "./request-signal.js";
import { mountNetwork } from "./network.js";
import { mountWorkspaceConfig } from "./workspace-config.js";
import { mountPricing } from "./pricing.js";
import { mountUsage } from "./usage.js";
import { mountAudit, writeAudit } from "./audit.js";
import { createRegistrationService, mountRegistration } from "./registration.js";
import { mountAccount } from "./account.js";
import { mountAdminUsers } from "./admin-users.js";
import { mountShares } from "./shares.js";
import type { DatabaseSync } from "node:sqlite";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { AGENT_PROTOCOL_VERSION, CanvasSession } from "../canvas/session.js";
import { type ServerConfig } from "../config.js";
import { logger } from "../utils/logger.js";
import { createCanvasMcpServer } from "./mcp.js";
import { AUTH_COOKIE, clearSessionCookie, createSessionToken, hashPasswordAsync, readCookie, sessionCookie, verifyPasswordAsync, verifySessionToken, type AuthOptions } from "./auth.js";
import { isValidUsername, type StoredUser, type UserRepository } from "./users.js";
import { canvasToolError } from "@infinite-canvas/shared/canvas/tools/errors";

/** Express 的 Request 上附带的认证与上下文信息；Express 5 的类型不方便做模块扩展，显式断言。 */
type AuthedRequest = Request & { user?: StoredUser; context?: UserContext };

/** 按用户解析出的运行时上下文；本地模式固定返回同一份。 */
export type UserContext = { storage: WorkspaceStorage; plugins: PluginManager; tasks: ModelTasks };
export type ContextResolver = (userId: string) => Promise<UserContext>;

/** 管理端需要的积分操作；CreditService 结构上满足。 */
export type CreditAccess = { available(): number; balance(): number; reserved(): number; running(): number; grant(amount: number, reason: string, refId?: string | null, idempotencyKey?: string | null): number };

const AUTH_TTL_SECONDS = 30 * 24 * 60 * 60;

/** 需要登录的路径：除登录/注册/品牌接口与公开分享以外的全部 API 与画布/MCP 通道。 */
function requireLogin(path: string): boolean {
    if (path === "/api/site") return false;
    if (path.startsWith("/api/auth/")) return false;
    // 公开分享本身就是发给没登录的人的。
    if (path.startsWith("/api/public/")) return false;
    return path === "/mcp" || path.startsWith("/api/") || path.startsWith("/canvas/");
}

export function createCanvasHttpApp(config: ServerConfig, session: CanvasSession, options?: {
    contextFor?: ContextResolver;
    /** 多用户模式：每个用户一条画布会话，避免 Agent 请求串到别人的画布。 */
    sessionFor?: (userId: string) => CanvasSession;
    users?: UserRepository;
    /** 新注册账号的积分赠送（默认 10，可配置）。 */
    onUserRegistered?: (user: StoredUser) => void;
    /** 读取用户可用积分，随登录态一起返回给前端。 */
    creditsFor?: (userId: string) => CreditAccess | undefined;
    /** 积分定价库；只有多用户模式才有。 */
    database?: DatabaseSync;
    /** 数据目录：注销账号时删除该用户的 blobs。 */
    dataDirectory?: string;
    /** 按用户取存储：分享公开访问时以被分享者为所有者读取画布。 */
    storageFor?: (userId: string) => WorkspaceStorage;
    /** 系统渠道：所有人可用，按定价扣积分。每次调用重新取，管理员保存后立即生效。 */
    systemChannels?: () => ModelChannel[];
    /** 在 404 兜底之前挂载额外路由（系统渠道等由启动层负责的接口）。 */
    mountExtra?: (app: express.Express) => void;
    web?: RequestHandler;
    auth?: AuthOptions;
}) {
    const app = express();
    app.disable("x-powered-by");
    const auth = options?.auth;
    const users = options?.users;
    // 认证配置存在且有账号 = 多用户模式；有认证配置却没账号是危险的半配置，直接拒绝启动。
    const multiUser = Boolean(auth && users);
    if (multiUser && users!.count() === 0) {
        throw new Error("已启用访问认证但没有任何账号：请先运行 migrate-storage 或创建管理员账号。");
    }
    // Agent 对话不扣积分，但按人按天限次；统计复用 tasks 表的 text 记录，不新增表。
    const agentDailyLimit = (() => {
        const value = Number(process.env.AGENT_DAILY_LIMIT ?? 200);
        return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 200;
    })();
    const agentUsageOf = (userId: string): { used: number; limit: number } => {
        if (!options?.database) return { used: 0, limit: agentDailyLimit };
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        const row = options.database.prepare("select count(*) as n from tasks where owner_id = ? and kind = 'text' and created_at >= ?").get(userId, start.toISOString()) as { n: number };
        return { used: row.n, limit: agentDailyLimit };
    };
    const recordAgentTurn = (userId: string) => {
        if (!options?.database) return;
        const now = new Date().toISOString();
        options.database.prepare("insert into tasks (id, owner_id, kind, status, quantity, succeeded, credits, unit_credits, created_at, updated_at) values (?, ?, 'text', 'completed', 1, 1, 0, 0, ?, ?)").run(`t_${randomUUID()}`, userId, now, now);
    };
    app.use((req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (multiUser) {
            if (req.method === "OPTIONS") return void res.sendStatus(204);
            const payload = verifySessionToken(readCookie(req.headers.cookie, AUTH_COOKIE), auth!.secret);
            const found = payload ? users!.findById(payload.userId) : null;
            const valid = found && !found.disabled && found.tokenVersion === payload!.tokenVersion;
            (req as AuthedRequest).user = valid ? found : undefined;
            if (!(req as AuthedRequest).user && requireLogin(req.path)) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
            return next();
        }
        if (!["127.0.0.1", "localhost", "[::1]"].includes(req.hostname)) return void res.sendStatus(403);
        const origin = req.headers.origin;
        const sameOrigin = !origin || origin === `http://${req.headers.host}`;
        const storageRequest = /^\/api\/(?:archive|storage|storage-inspection|assets|models|channels|network|workspace-config|plugins)(?:\/|$)/i.test(req.path);
        if (storageRequest && !sameOrigin) return void res.sendStatus(403);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "content-type,x-canvas-client-id,x-canvas-project-id,mcp-protocol-version,mcp-session-id");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Private-Network", "true");
        if (origin && !storageRequest) res.setHeader("Access-Control-Allow-Origin", origin);
        if (req.method === "OPTIONS" && (req.headers["access-control-request-method"] || !/^\/api\/network\/sync\/?$/i.test(req.path))) return void res.sendStatus(204);
        const protectedRoute = storageRequest || /^\/(?:mcp|api\/tools(?:\/list)?)\/?$/i.test(req.path) || ["/canvas/state", "/canvas/activate", "/canvas/result"].includes(req.path) && req.method === "POST";
        if (protectedRoute && !sameOrigin) return void res.sendStatus(403);
        next();
    });
    if (multiUser) {
        const ttl = auth!.ttlSeconds ?? AUTH_TTL_SECONDS;
        // 登录/注册/me 统一返回同一份用户视图，前端只需要认这一个结构。
        const userView = (user: StoredUser) => ({ id: user.id, username: user.username, role: user.role, credits: options?.creditsFor?.(user.id)?.available() ?? null, mustChangePassword: user.mustChangePassword });
        const signIn = (res: Response, user: StoredUser) => {
            res.setHeader("Set-Cookie", sessionCookie(createSessionToken(auth!.secret, user.id, user.tokenVersion, ttl), ttl, auth!.secure === true));
            res.json({ ok: true, user: userView(user) });
        };
        const registerEnabled = process.env.REGISTER_ENABLED === "1";
        // 注册模式与邀请码：默认看环境变量，管理员改过之后以数据库为准。
        const registration = options?.database ? createRegistrationService(options.database) : null;
        app.get("/api/auth/config", (_req: Request, res: Response) => {
            const mode = registration?.mode() ?? (registerEnabled ? "open" : "closed");
            res.json({ registerEnabled: mode !== "closed", registrationMode: mode, requireInvite: mode === "invite" });
        });
        app.post("/api/auth/login", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
            const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
            const password = typeof req.body?.password === "string" ? req.body.password : "";
            const user = username && password ? users!.findByUsername(username) : null;
            // 用户名不存在与密码错误返回同一提示，避免枚举账号。
            if (!user || user.disabled || !(await verifyPasswordAsync(password, user.passwordHash))) {
                return void res.status(401).json({ ok: false, error: { code: "INVALID_CREDENTIALS", message: "用户名或密码不正确。" } });
            }
            signIn(res, user);
        });
        app.post("/api/auth/register", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
            const mode = registration?.mode() ?? (registerEnabled ? "open" : "closed");
            if (mode === "closed") return void res.status(403).json({ ok: false, error: { code: "REGISTER_DISABLED", message: "当前未开放注册。" } });
            const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
            const password = typeof req.body?.password === "string" ? req.body.password : "";
            if (!isValidUsername(username)) return void res.status(400).json({ ok: false, error: { code: "INVALID_USERNAME", message: "用户名需为 3–32 位字母、数字、下划线或连字符。" } });
            if (password.length < 8) return void res.status(400).json({ ok: false, error: { code: "WEAK_PASSWORD", message: "密码至少 8 位。" } });
            // 先查重再消费邀请码，避免用户名被占时白白作废一个码。
            if (users!.findByUsername(username)) return void res.status(409).json({ ok: false, error: { code: "USERNAME_TAKEN", message: "该用户名已被占用。" } });
            if (mode === "invite") {
                const code = typeof req.body?.inviteCode === "string" ? req.body.inviteCode.trim() : "";
                if (!code) return void res.status(400).json({ ok: false, error: { code: "INVITE_REQUIRED", message: "需要邀请码才能注册。" } });
                if (!registration!.consumeInvite(code)) return void res.status(400).json({ ok: false, error: { code: "INVITE_INVALID", message: "邀请码无效、已用完或已过期。" } });
            }
            const user = users!.create({ username, passwordHash: await hashPasswordAsync(password), mustChangePassword: false });
            if (!user) return void res.status(409).json({ ok: false, error: { code: "USERNAME_TAKEN", message: "该用户名已被占用。" } });
            if (options?.database) writeAudit(options.database, user.id, "register", user.id, { mode });
            options?.onUserRegistered?.(user);
            signIn(res, user);
        });
        app.post("/api/auth/logout", (_req: Request, res: Response) => {
            res.setHeader("Set-Cookie", clearSessionCookie());
            res.json({ ok: true });
        });
        // 自己改密码：校验旧密码，改完推进 tokenVersion 并给当前会话换一张票。
        app.post("/api/auth/password", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
            const current = (req as AuthedRequest).user;
            if (!current) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
            const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
            const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
            if (!(await verifyPasswordAsync(currentPassword, current.passwordHash))) return void res.status(400).json({ ok: false, error: { code: "INVALID_CURRENT_PASSWORD", message: "当前密码不正确。" } });
            if (newPassword.length < 8) return void res.status(400).json({ ok: false, error: { code: "WEAK_PASSWORD", message: "新密码至少 8 位。" } });
            if (newPassword === currentPassword) return void res.status(400).json({ ok: false, error: { code: "SAME_PASSWORD", message: "新密码不能与当前密码相同。" } });
            users!.changePassword(current.id, await hashPasswordAsync(newPassword));
            const updated = users!.findById(current.id)!;
            // 旧 tokenVersion 已经作废，当前这个窗口要重新签发一次，否则改完密码自己就被踢了。
            res.setHeader("Set-Cookie", sessionCookie(createSessionToken(auth!.secret, updated.id, updated.tokenVersion, ttl), ttl, auth!.secure === true));
            res.json({ ok: true, user: userView(updated) });
        });
        app.get("/api/auth/me", (req: Request, res: Response) => {
            const current = (req as AuthedRequest).user;
            if (!current) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
            res.json({ ok: true, user: userView(current) });
        });
        // 余额明细：前端在生成按钮旁展示余额、进行中占用与今日对话次数。
        app.get("/api/credits", (req: Request, res: Response) => {
            const current = (req as AuthedRequest).user;
            if (!current) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
            const credits = options?.creditsFor?.(current.id);
            res.json({
                ok: true,
                credits: credits ? { balance: credits.balance(), reserved: credits.reserved(), available: credits.available(), running: credits.running() } : null,
                agent: options?.database ? agentUsageOf(current.id) : null,
            });
        });
        // 积分流水与磁盘用量：账户页签用，用户只看自己的。
        app.get("/api/credits/ledger", (req: Request, res: Response) => {
            const current = (req as AuthedRequest).user;
            if (!current) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
            if (!options?.database) return void res.json({ ok: true, items: [], usage: null });
            const requested = Number(req.query.limit);
            const limit = Number.isFinite(requested) ? Math.min(200, Math.max(1, Math.floor(requested))) : 50;
            const rows = options.database.prepare("select id, delta, reason, ref_id, balance_after, created_at from credit_ledger where user_id = ? order by created_at desc limit ?").all(current.id, limit) as { id: string; delta: number; reason: string; ref_id: string | null; balance_after: number; created_at: string }[];
            const used = (options.database.prepare("select bytes from usage where owner_id = ?").get(current.id) as { bytes: number } | undefined)?.bytes ?? 0;
            res.json({
                ok: true,
                items: rows.map((row) => ({ id: row.id, delta: row.delta, reason: row.reason, refId: row.ref_id, balanceAfter: row.balance_after, createdAt: row.created_at })),
                usage: { bytes: used, quotaBytes: current.quotaBytes },
            });
        });
        if (options?.database) mountPricing(app, options.database, (req) => (req as AuthedRequest).user);
        if (options?.database) mountUsage(app, options.database, (req) => (req as AuthedRequest).user);
        if (options?.database) mountAudit(app, options.database, (req) => (req as AuthedRequest).user);
        if (registration) mountRegistration(app, registration, (req) => (req as AuthedRequest).user);
        if (options?.database && options.storageFor && options.dataDirectory) {
            mountAccount(app, {
                db: options.database,
                dataDirectory: options.dataDirectory,
                users: users!,
                storageFor: options.storageFor,
                actorOf: (req) => (req as AuthedRequest).user,
            });
        }
        if (options?.creditsFor) mountAdminUsers(app, { users: users!, creditsFor: options.creditsFor, actorOf: (req) => (req as AuthedRequest).user, database: options.database });
        // 分享：需要数据库、按用户读取画布，以及会话签名密钥来做验证码放行票据。
        if (options?.database && options.storageFor) {
            mountShares(app, {
                db: options.database,
                storageOf: options.storageFor,
                actorOf: (req) => (req as AuthedRequest).user,
                secret: auth!.secret,
                secure: auth!.secure === true,
            });
        }
    }
    // 只为需要业务数据的请求解析上下文，静态资源和登录接口不建实例。
    app.use((req, _res, next) => {
        if (!options?.contextFor) return next();
        if (!req.path.startsWith("/api/") && !req.path.startsWith("/canvas/") && req.path !== "/mcp") return next();
        if (req.path.startsWith("/api/auth/")) return next();
        const current = (req as AuthedRequest).user;
        // 多用户模式下未登录请求已经在前面返回 401；本地模式没有用户，交给 contextFor 返回固定上下文。
        if (multiUser && !current) return next();
        options.contextFor(current?.id ?? "").then((context) => {
            (req as AuthedRequest).context = context;
            next();
        }, next);
    });
    if (options?.contextFor) {
        const contextOf = (req: any) => (req as AuthedRequest).context!;
        mountStorage(app, (req) => contextOf(req).storage);
        mountNetwork(app);
        app.use(["/api/models", "/api/channels", "/api/workspace-config"], express.json({ limit: Infinity }));
        app.use(express.json({ limit: "30mb" }));
        mountPlugins(app, (req) => contextOf(req).plugins);
        // Agent 对话按人按天限次；必须注册在 mountModels 的路由之前。
        if (multiUser && options.database) {
            app.use("/api/models/agent", (req: Request, res: Response, next: NextFunction) => {
                const current = (req as AuthedRequest).user;
                if (!current) return next();
                const usage = agentUsageOf(current.id);
                if (usage.limit > 0 && usage.used >= usage.limit) {
                    return void res.status(429).json({ error: { code: "AGENT_DAILY_LIMIT", message: `今天的对话次数已用完（${usage.limit} 轮），明天再来。` } });
                }
                recordAgentTurn(current.id);
                next();
            });
        }
        mountModels(app, (req) => contextOf(req).storage, (req) => contextOf(req).tasks, options.systemChannels ?? (() => []));
        mountWorkspaceConfig(app, (req) => contextOf(req).storage);
    }
    const sessionOf = (req: Request) => {
        const current = (req as AuthedRequest).user;
        return options?.sessionFor && current ? options.sessionFor(current.id) : session;
    };
    app.get("/health", (_req, res) => res.json(session.health()));
    app.get("/config", (_req, res) => res.json({ ok: true, protocolVersion: AGENT_PROTOCOL_VERSION, url: config.url, mcp: config.mcp }));
    app.post("/canvas/state", (req, res) => {
        sessionOf(req).updateState(req.query.clientId as string, req.body.snapshot, req.body.pluginTools === true);
        res.json({ ok: true });
    });
    app.post("/canvas/activate", (req, res) => {
        sessionOf(req).activateClient(req.query.clientId as string);
        res.json({ ok: true });
    });
    app.post("/canvas/result", (req, res) => {
        const ok = sessionOf(req).resolveResult(req.query.clientId as string, req.body);
        res.status(ok ? 200 : 409).json({ ok });
    });
    app.post("/api/tools/list", async (req, res) => {
        res.json({ ok: true, result: await sessionOf(req).listPluginTools(req.body.clientId, req.body.projectId, requestSignal(res)) });
    });
    app.post("/api/tools", async (req, res) => {
        res.json({ ok: true, result: await sessionOf(req).callTool(req.body.name, req.body.input, req.body.clientId, req.body.projectId, requestSignal(res)) });
    });
    app.post("/mcp", async (req, res) => {
        const targetClientId = req.headers["x-canvas-client-id"] as string | undefined;
        const projectId = req.headers["x-canvas-project-id"] as string | undefined;
        const connection = requestSignal(res);
        const server = createCanvasMcpServer(
            (name, input, clientId, requestedProjectId, signal) => sessionOf(req).callTool(name, input, targetClientId ?? clientId, projectId ?? requestedProjectId, signal ? AbortSignal.any([connection, signal]) : connection),
            signal => sessionOf(req).listPluginTools(targetClientId, projectId, AbortSignal.any([connection, signal])),
        );
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => { void transport.close(); void server.close(); });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    });
    app.get("/mcp", (_req, res) => res.sendStatus(405));
    app.delete("/mcp", (_req, res) => res.sendStatus(405));
    options?.mountExtra?.(app);
    if (options?.web) {
        const web = options.web;
        app.use((req, res, next) => req.path === "/api" || req.path.startsWith("/api/") ? next() : web(req, res, next));
    }
    app.use((_req, res) => res.status(404).json({ ok: false, error: "该操作不存在。" }));
    app.use((error: Error, req: Request, res: Response, _next: NextFunction) => {
        logger.error("Canvas MCP request failed", { path: req.path, name: req.body?.name, clientId: req.body?.clientId, error });
        if (error instanceof StorageError) return void res.status(400).json({ ok: false, error: { code: error.code, message: error.message } });
        res.status(500).json({ ok: false, error: /^\/api\/(?:archive|storage|storage-inspection|assets)(?:\/|$)/i.test(req.path) ? { code: "STORAGE_UNAVAILABLE", message: new StorageError("STORAGE_UNAVAILABLE").message } : canvasToolError(error) });
    });
    return app;
}

// 推送改用 WebSocket：浏览器对同一地址最多 6 个普通连接，长连接会让多开的页面卡住，WebSocket 不占这部分名额。
export function mountEventSockets(http: Server, session: CanvasSession, storageFor: (userId: string | null) => WorkspaceStorage, users?: UserRepository, auth?: AuthOptions, sessionFor?: (userId: string) => CanvasSession) {
    const sockets = new WebSocketServer({ noServer: true });
    http.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url!, "http://127.0.0.1");
        if (url.pathname !== "/events" && url.pathname !== "/api/storage/events") return;
        // WebSocket 不受浏览器跨域限制，必须校验来源：多用户模式校验会话，本地模式只接受本机同源页面。
        let userId: string | null = null;
        if (auth && users) {
            const payload = verifySessionToken(readCookie(req.headers.cookie, AUTH_COOKIE), auth.secret);
            const user = payload ? users.findById(payload.userId) : null;
            if (!user || user.disabled || user.tokenVersion !== payload!.tokenVersion) return void socket.destroy();
            userId = user.id;
        } else if (auth || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(`http://${req.headers.host}`).hostname) || req.headers.origin !== `http://${req.headers.host}`) return void socket.destroy();
        sockets.handleUpgrade(req, socket, head, (client) => {
            // 反向代理和隧道会掐断空闲连接（nginx 600s、Cloudflare 约 100s、家用 NAT 更短），
            // 每 25 秒发一次协议层 ping，让通道始终有数据流动，避免前端误判"存储不可用"。
            const keepalive = setInterval(() => {
                if (client.readyState === WebSocket.OPEN) client.ping();
            }, 25000);
            client.on("close", () => clearInterval(keepalive));
            client.on("error", () => clearInterval(keepalive));
            if (url.pathname === "/api/storage/events") return watchStorage(client, storageFor(userId));
            const clientId = url.searchParams.get("clientId");
            if (!clientId) return void client.close(1008);
            // 多用户下每个用户自己的画布会话，避免 Agent 事件推到别人的画布。
            (sessionFor && userId ? sessionFor(userId) : session).openEvents(clientId, client);
        });
    });
}
