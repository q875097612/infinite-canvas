import { createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import express, { type Express, type Request, type Response } from "express";
import { z } from "zod";

import { shareExpirySchema, type ShareSummary } from "@infinite-canvas/shared/share";
import type { WorkspaceStorage } from "../storage/workspace-storage.js";
import { createRateLimiter } from "../shares/rate-limit.js";
import { createShareRepository, hashPasscodeAsync, shareExpired, shareSummary, shareUsable, verifyPasscodeAsync, type ShareRecord } from "../shares/shares.js";
import { sharedAssetKeys, sharedProjectFromDocument } from "../shares/project-snapshot.js";
import type { StoredUser } from "./users.js";

const SHARE_COOKIE_PREFIX = "ic_share_";
const GRANT_TTL_SECONDS = 12 * 60 * 60;
const SHARE_COOKIE_MAX_AGE = GRANT_TTL_SECONDS;
const PASSPORT_PATTERN = /^\d{4,6}$/;

const createShareSchema = z.object({
    targetId: z.string().min(1),
    passcode: z.string().regex(PASSPORT_PATTERN).nullable().optional(),
    expiry: shareExpirySchema.nullable().optional(),
}).strict();

type ShareOptions = {
    db: DatabaseSync;
    storageOf: (userId: string) => WorkspaceStorage;
    actorOf: (req: Request) => StoredUser | undefined;
    secret: string;
    secure?: boolean;
};

type ProjectLookup = { storage: WorkspaceStorage; document: unknown } | null;

function shareGrant(secret: string, token: string, now = Math.floor(Date.now() / 1000)): string {
    const expires = now + GRANT_TTL_SECONDS;
    const signature = createHmac("sha256", secret).update(`${token}.${expires}`).digest("base64url");
    return `${expires}.${signature}`;
}

function grantValid(secret: string, token: string, value: string | undefined, now = Math.floor(Date.now() / 1000)): boolean {
    if (!value) return false;
    const [expiresPart, signature] = value.split(".");
    if (!expiresPart || !signature) return false;
    const expires = Number(expiresPart);
    if (!Number.isFinite(expires) || expires <= now) return false;
    const expected = createHmac("sha256", secret).update(`${token}.${expiresPart}`).digest("base64url");
    const left = Buffer.from(expected);
    const right = Buffer.from(signature);
    return left.length === right.length && timingSafeEqual(left, right);
}

function readShareCookie(header: string | undefined, token: string): string | undefined {
    if (!header) return undefined;
    const name = SHARE_COOKIE_PREFIX + token;
    for (const part of header.split(";")) {
        const index = part.indexOf("=");
        if (index < 0 || part.slice(0, index).trim() !== name) continue;
        try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return undefined; }
    }
    return undefined;
}

export function mountShares(app: Express, options: ShareOptions) {
    const repository = createShareRepository(options.db);
    const unlockByToken = createRateLimiter({ limit: 10, windowMs: 10 * 60_000 });
    const unlockByAddress = createRateLimiter({ limit: 60, windowMs: 10 * 60_000 });
    const readByAddress = createRateLimiter({ limit: 1200, windowMs: 10 * 60_000 });
    const clientAddress = (req: Request) => (req.ip || req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");

    const requireUser = (req: Request, res: Response): StoredUser | null => {
        const actor = options.actorOf(req);
        if (!actor) { res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } }); return null; }
        return actor;
    };

    const readProject = async (userId: string, targetId: string): Promise<ProjectLookup> => {
        const storage = options.storageOf(userId);
        const record = await storage.read("projects", targetId).catch(() => null);
        if (!record || record.value === null) return null;
        return { storage, document: record.value };
    };

    const documentTitle = (document: unknown, fallback: string) => {
        if (document && typeof document === "object" && typeof (document as { title?: unknown }).title === "string") {
            const title = (document as { title: string }).title.trim();
            if (title) return title;
        }
        return fallback;
    };

    const summaryOf = (share: ShareRecord, title: string): ShareSummary => shareSummary(share, title);

    /** 登录用户：查询某个项目当前的分享状态。 */
    app.get("/api/shares", async (req: Request, res: Response) => {
        const actor = requireUser(req, res);
        if (!actor) return;
        const targetId = typeof req.query.targetId === "string" ? req.query.targetId : undefined;
        const shares = repository.listByOwner(actor.id).filter((share) => shareUsable(share));
        if (!targetId) return void res.json({ shares: shares.map((share) => summaryOf(share, "")) });
        const share = shares.find((item) => item.targetId === targetId && item.kind === "project") ?? null;
        if (!share) return void res.json({ share: null });
        const project = await readProject(actor.id, targetId);
        const title = project ? documentTitle(project.document, "未命名画布") : "";
        res.json({ share: summaryOf(share, title) });
    });

    /** 创建或更新分享：同一项目始终复用同一个链接。 */
    app.post("/api/shares", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
        const actor = requireUser(req, res);
        if (!actor) return;
        const parsed = createShareSchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ ok: false, error: { code: "INVALID_SHARE", message: "分享设置不正确。" } });
        const { targetId, passcode, expiry } = parsed.data;
        const project = await readProject(actor.id, targetId);
        if (!project) return void res.status(404).json({ ok: false, error: { code: "SHARE_TARGET_MISSING", message: "这个画布不存在或已经删除。" } });
        const title = documentTitle(project.document, "未命名画布");
        const existing = repository.findActive(actor.id, targetId, "project");
        // passcode 省略 = 沿用原密码（前端无法回显哈希），null = 关闭密码，字符串 = 设置新密码。
        const passcodeHash = passcode === undefined
            ? existing?.passcodeHash ?? null
            : passcode === null ? null : await hashPasscodeAsync(passcode, options.secret);
        const expiresAt = expiry ? new Date(Date.now() + { "1d": 86400, "7d": 604800, "30d": 2592000 }[expiry] * 1000).toISOString() : null;
        if (existing) {
            repository.updateAccess(existing.token, passcodeHash, expiresAt);
            return void res.json({ share: summaryOf({ ...existing, passcodeHash, expiresAt, revoked: false }, title) });
        }
        const created = repository.create({ ownerId: actor.id, targetId, kind: "project", passcodeHash, expiresAt });
        res.json({ share: summaryOf(created, title) });
    });

    /** 撤销：删除后旧链接立即 404，也不会再被 findActive 复用。 */
    app.delete("/api/shares/:token", (req: Request, res: Response) => {
        const actor = requireUser(req, res);
        if (!actor) return;
        if (!repository.revoke(String(req.params.token), actor.id)) return void res.status(404).json({ ok: false, error: { code: "SHARE_NOT_FOUND", message: "链接不存在。" } });
        res.json({ ok: true });
    });

    // ---------- 公开访问：不需要登录 ----------

    const shareFor = (req: Request, res: Response): ShareRecord | null => {
        const share = repository.find(String(req.params.token));
        if (!share || !shareUsable(share)) {
            res.status(404).json({ ok: false, error: { code: "SHARE_NOT_FOUND", message: "链接不存在或已失效。" } });
            return null;
        }
        return share;
    };

    const unlocked = (req: Request, share: ShareRecord) => !share.passcodeHash || grantValid(options.secret, share.token, readShareCookie(req.headers.cookie, share.token));

    const lockedResponse = (res: Response) => res.status(403).json({ ok: false, error: { code: "SHARE_LOCKED", message: "请输入访问密码。" } });

    app.get("/api/public/shares/:token", async (req: Request, res: Response) => {
        if (!readByAddress(clientAddress(req))) return void res.status(429).json({ ok: false, error: { code: "SHARE_RATE_LIMITED", message: "访问过于频繁，请稍后再试。" } });
        const share = shareFor(req, res);
        if (!share) return;
        const project = await readProject(share.ownerId, share.targetId);
        const title = project ? documentTitle(project.document, "未命名画布") : "未命名画布";
        res.json({
            ok: true,
            share: { title, hasPasscode: Boolean(share.passcodeHash), unlocked: unlocked(req, share), createdAt: share.createdAt, expiresAt: share.expiresAt },
        });
    });

    app.post("/api/public/shares/:token/unlock", express.json({ limit: "4kb" }), async (req: Request, res: Response) => {
        const address = clientAddress(req);
        if (!unlockByAddress(address)) return void res.status(429).json({ ok: false, error: { code: "SHARE_RATE_LIMITED", message: "尝试过于频繁，请稍后再试。" } });
        const share = shareFor(req, res);
        if (!share) return;
        if (!unlockByToken(share.token)) return void res.status(429).json({ ok: false, error: { code: "SHARE_RATE_LIMITED", message: "尝试过于频繁，请稍后再试。" } });
        if (!share.passcodeHash) return void res.json({ ok: true });
        const passcode = typeof req.body?.passcode === "string" ? req.body.passcode.trim() : "";
        if (!PASSPORT_PATTERN.test(passcode) || !(await verifyPasscodeAsync(passcode, share.passcodeHash, options.secret))) {
            return void res.status(401).json({ ok: false, error: { code: "SHARE_PASSCODE_INVALID", message: "访问密码不正确。" } });
        }
        res.setHeader("Set-Cookie", `${SHARE_COOKIE_PREFIX}${share.token}=${encodeURIComponent(shareGrant(options.secret, share.token))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SHARE_COOKIE_MAX_AGE}${options.secure ? "; Secure" : ""}`);
        res.json({ ok: true });
    });

    app.get("/api/public/shares/:token/content", async (req: Request, res: Response) => {
        if (!readByAddress(clientAddress(req))) return void res.status(429).json({ ok: false, error: { code: "SHARE_RATE_LIMITED", message: "访问过于频繁，请稍后再试。" } });
        const share = shareFor(req, res);
        if (!share) return;
        if (!unlocked(req, share)) return void lockedResponse(res);
        const project = await readProject(share.ownerId, share.targetId);
        const shared = project ? sharedProjectFromDocument(project.document) : null;
        if (!shared) return void res.status(404).json({ ok: false, error: { code: "SHARE_NOT_FOUND", message: "链接不存在或已失效。" } });
        repository.recordView(share.token);
        res.json({ ok: true, project: shared });
    });

    app.get("/api/public/shares/:token/assets/:collection/:key", async (req: Request, res: Response) => {
        if (!readByAddress(clientAddress(req))) return void res.status(429).json({ ok: false, error: { code: "SHARE_RATE_LIMITED", message: "访问过于频繁，请稍后再试。" } });
        const share = shareFor(req, res);
        if (!share) return;
        if (!unlocked(req, share)) return void lockedResponse(res);
        const collection = String(req.params.collection);
        const key = String(req.params.key);
        if (!["images", "previews", "media"].includes(collection)) return void res.status(404).end();
        const project = await readProject(share.ownerId, share.targetId);
        const shared = project ? sharedProjectFromDocument(project.document) : null;
        if (!shared) return void res.sendStatus(404);
        // previews 与 images 共用同一个键，白名单统一按 images/media 记录。
        const allowed = sharedAssetKeys(shared).some((asset) => asset.key === key && (asset.collection === collection || collection === "previews" && asset.collection === "images"));
        if (!allowed) return void res.status(404).end();
        const asset = await project!.storage.openAsset(collection, key).catch(() => null);
        if (!asset) return void res.sendStatus(404);
        try {
            if (res.destroyed) return;
            res.setHeader("Content-Type", asset.mime);
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Cache-Control", "private, max-age=300");
            await new Promise<void>((resolve, reject) => {
                const stream = asset.handle.createReadStream({ start: 0 });
                stream.on("error", reject);
                stream.on("end", resolve);
                stream.pipe(res);
            });
        } finally {
            await asset.handle.close().catch(() => undefined);
        }
    });
}
