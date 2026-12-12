import express, { type Express, type Request, type Response } from "express";
import type { DatabaseSync } from "node:sqlite";

import { hashPasswordAsync } from "./auth.js";
import { isValidUsername, type StoredUser, type UserRepository } from "./users.js";
import { writeAudit } from "./audit.js";

type CreditAccess = { available(): number; grant(amount: number, reason: string, refId?: string | null, idempotencyKey?: string | null): number };

/**
 * 管理员用户管理：列表、建号、充值、重置密码、禁用与配额。
 * 没有邮箱体系，重置密码就是直接设新密码并把 tokenVersion +1（旧会话立刻失效）。
 */
export function mountAdminUsers(app: Express, options: { users: UserRepository; creditsFor: (userId: string) => CreditAccess | undefined; actorOf: (req: Request) => StoredUser | undefined; database?: DatabaseSync }) {
    const requireAdmin = (req: Request, res: Response): StoredUser | null => {
        const actor = options.actorOf(req);
        if (!actor) { res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } }); return null; }
        if (actor.role !== "admin") { res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以管理用户。" } }); return null; }
        return actor;
    };
    const usedOf = options.database?.prepare("select bytes from usage where owner_id = ?");
    const view = (user: StoredUser) => ({
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.createdAt,
        disabled: user.disabled,
        quotaBytes: user.quotaBytes,
        balance: user.balance,
        available: options.creditsFor(user.id)?.available() ?? user.balance,
        usedBytes: usedOf ? (usedOf.get(user.id) as { bytes: number } | undefined)?.bytes ?? 0 : 0,
    });

    app.get("/api/admin/users", (req: Request, res: Response) => {
        if (!requireAdmin(req, res)) return;
        res.json({ items: options.users.list().map(view) });
    });

    app.post("/api/admin/users", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
        const actor = requireAdmin(req, res);
        if (!actor) return;
        const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
        const password = typeof req.body?.password === "string" ? req.body.password : "";
        const role = req.body?.role === "admin" ? "admin" : "user";
        if (!isValidUsername(username)) return void res.status(400).json({ ok: false, error: { code: "INVALID_USERNAME", message: "用户名需为 3–32 位字母、数字、下划线或连字符。" } });
        if (password.length < 8) return void res.status(400).json({ ok: false, error: { code: "WEAK_PASSWORD", message: "密码至少 8 位。" } });
        const created = options.users.create({ username, passwordHash: await hashPasswordAsync(password), role });
        if (!created) return void res.status(409).json({ ok: false, error: { code: "USERNAME_TAKEN", message: "该用户名已被占用。" } });
        if (options.database) writeAudit(options.database, actor.id, "user.create", created.id, { username: created.username, role });
        res.json({ ok: true, user: view(created) });
    });

    app.post("/api/admin/users/:id/grant", express.json({ limit: "8kb" }), (req: Request, res: Response) => {
        const actor = requireAdmin(req, res);
        if (!actor) return;
        const target = options.users.findById(String(req.params.id));
        if (!target) return void res.status(404).json({ ok: false, error: { code: "USER_NOT_FOUND", message: "找不到这个用户。" } });
        const amount = req.body?.amount;
        // 只接受真正的整数：字符串 "10" 不当作 10，避免前端类型错误被静默接受。
        if (typeof amount !== "number" || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100000) return void res.status(400).json({ ok: false, error: { code: "INVALID_AMOUNT", message: "积分需为非零整数，绝对值不超过 100000。" } });
        const credits = options.creditsFor(target.id);
        if (!credits) return void res.status(409).json({ ok: false, error: { code: "CREDITS_DISABLED", message: "当前部署没有启用积分。" } });
        // 扣回不能把余额扣成负数，避免出现"欠费"状态。
        if (amount < 0 && credits.available() + amount < 0) return void res.status(400).json({ ok: false, error: { code: "INSUFFICIENT_BALANCE", message: "扣减不能超过该用户的可用积分。" } });
        const balance = credits.grant(amount, "admin_grant", target.id, null);
        if (options.database) writeAudit(options.database, actor.id, "user.grant", target.id, { amount, balance });
        res.json({ ok: true, balance, available: credits.available() });
    });

    app.post("/api/admin/users/:id/password", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
        const actor = requireAdmin(req, res);
        if (!actor) return;
        const target = options.users.findById(String(req.params.id));
        if (!target) return void res.status(404).json({ ok: false, error: { code: "USER_NOT_FOUND", message: "找不到这个用户。" } });
        const password = typeof req.body?.password === "string" ? req.body.password : "";
        if (password.length < 8) return void res.status(400).json({ ok: false, error: { code: "WEAK_PASSWORD", message: "密码至少 8 位。" } });
        options.users.setPassword(target.id, await hashPasswordAsync(password));
        if (options.database) writeAudit(options.database, actor.id, "user.password", target.id);
        res.json({ ok: true });
    });

    app.patch("/api/admin/users/:id", express.json({ limit: "8kb" }), (req: Request, res: Response) => {
        const actor = requireAdmin(req, res);
        if (!actor) return;
        const target = options.users.findById(String(req.params.id));
        if (!target) return void res.status(404).json({ ok: false, error: { code: "USER_NOT_FOUND", message: "找不到这个用户。" } });
        const detail: Record<string, unknown> = {};
        if (typeof req.body?.disabled === "boolean") {
            // 别把自己锁在门外。
            if (target.id === actor.id && req.body.disabled) return void res.status(400).json({ ok: false, error: { code: "CANNOT_DISABLE_SELF", message: "不能禁用当前登录的管理员。" } });
            options.users.setDisabled(target.id, req.body.disabled);
            detail.disabled = req.body.disabled;
        }
        if (req.body?.quotaBytes === null || typeof req.body?.quotaBytes === "number") {
            const quota = req.body.quotaBytes === null ? null : Math.max(0, Math.round(req.body.quotaBytes));
            options.users.setQuota(target.id, quota);
            detail.quotaBytes = quota;
        }
        if (options.database && Object.keys(detail).length) writeAudit(options.database, actor.id, "user.update", target.id, detail);
        res.json({ ok: true, user: view(options.users.findById(target.id)!) });
    });
}
