import express, { type Express, type Request, type Response } from "express";
import { randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { StoredUser } from "./users.js";
import { writeAudit } from "./audit.js";

export type RegistrationMode = "closed" | "open" | "invite";

export type InviteCode = {
    code: string;
    note: string | null;
    maxUses: number;
    used: number;
    expiresAt: string | null;
    disabled: boolean;
    createdBy: string | null;
    createdAt: string;
    lastUsedAt: string | null;
};

const MODE_KEY = "registration_mode";
// 去掉容易看错的 0/O/1/I 等字符。
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newCode() {
    let code = "";
    for (let index = 0; index < 8; index += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return code;
}

/**
 * 注册开关与邀请码。
 * 默认模式由环境变量 REGISTER_ENABLED 决定，管理员在设置里改过之后以数据库为准。
 */
export function createRegistrationService(db: DatabaseSync) {
    const readSetting = db.prepare("select value from app_settings where key = ?");
    const writeSetting = db.prepare(`
        insert into app_settings (key, value, updated_at) values (?, ?, ?)
        on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
    `);
    const insertInvite = db.prepare(`
        insert into invite_codes (code, note, max_uses, used, expires_at, disabled, created_by, created_at, last_used_at)
        values (?, ?, ?, 0, ?, 0, ?, ?, null)
    `);
    const findInvite = db.prepare("select * from invite_codes where code = ?");
    const listInvites = db.prepare(`
        select code, note, max_uses as maxUses, used, expires_at as expiresAt, disabled,
               created_by as createdBy, created_at as createdAt, last_used_at as lastUsedAt
        from invite_codes order by created_at desc limit 200
    `);
    const consume = db.prepare("update invite_codes set used = used + 1, last_used_at = ? where code = ? and disabled = 0 and used < max_uses and (expires_at is null or expires_at > ?)");
    const revoke = db.prepare("update invite_codes set disabled = 1 where code = ?");

    function mode(): RegistrationMode {
        const stored = (readSetting.get(MODE_KEY) as { value: string } | undefined)?.value;
        if (stored === "closed" || stored === "open" || stored === "invite") return stored;
        return process.env.REGISTER_ENABLED === "1" ? "open" : "closed";
    }

    function setMode(next: RegistrationMode, actorId: string) {
        writeSetting.run(MODE_KEY, next, new Date().toISOString());
        writeAudit(db, actorId, "registration.mode", null, { mode: next });
    }

    function list(): InviteCode[] {
        return (listInvites.all() as Record<string, unknown>[]).map((row) => ({
            code: row.code as string,
            note: (row.note as string | null) ?? null,
            maxUses: Number(row.maxUses),
            used: Number(row.used),
            expiresAt: (row.expiresAt as string | null) ?? null,
            disabled: Number(row.disabled) === 1,
            createdBy: (row.createdBy as string | null) ?? null,
            createdAt: row.createdAt as string,
            lastUsedAt: (row.lastUsedAt as string | null) ?? null,
        }));
    }

    function create(options: { note?: string; maxUses?: number; expiresInDays?: number }, actorId: string): InviteCode {
        const maxUses = Number.isFinite(options.maxUses) ? Math.min(10000, Math.max(1, Math.floor(options.maxUses!))) : 1;
        const days = Number.isFinite(options.expiresInDays) ? Math.min(365, Math.max(1, Math.floor(options.expiresInDays!))) : null;
        const expiresAt = days ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
        const note = typeof options.note === "string" && options.note.trim() ? options.note.trim().slice(0, 80) : null;
        let code = newCode();
        // 极小概率撞码，重试几次即可。
        for (let attempt = 0; attempt < 5 && findInvite.get(code); attempt += 1) code = newCode();
        insertInvite.run(code, note, maxUses, expiresAt, actorId, new Date().toISOString());
        writeAudit(db, actorId, "invite.create", code, { maxUses, expiresAt, note });
        return list().find((item) => item.code === code)!;
    }

    /** 消费一次邀请码：只有存在、未停用、未过期、还有次数时才成功。 */
    function consumeInvite(code: string): boolean {
        const result = consume.run(new Date().toISOString(), code.toUpperCase(), new Date().toISOString());
        return Number(result.changes) > 0;
    }

    function revokeInvite(code: string, actorId: string): boolean {
        const result = revoke.run(code.toUpperCase());
        if (Number(result.changes) > 0) writeAudit(db, actorId, "invite.revoke", code.toUpperCase());
        return Number(result.changes) > 0;
    }

    return { mode, setMode, list, create, consumeInvite, revokeInvite };
}

/** 管理端：注册模式与邀请码。 */
export function mountRegistration(app: Express, service: ReturnType<typeof createRegistrationService>, actorOf: (req: Request) => StoredUser | undefined) {
    const requireAdmin = (req: Request, res: Response) => {
        if (actorOf(req)?.role !== "admin") { res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以管理注册与邀请码。" } }); return false; }
        return true;
    };

    app.get("/api/admin/registration", (req: Request, res: Response) => {
        if (!requireAdmin(req, res)) return;
        res.json({ ok: true, mode: service.mode() });
    });

    app.put("/api/admin/registration", express.json({ limit: "8kb" }), (req: Request, res: Response) => {
        const actor = actorOf(req);
        if (actor?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以管理注册与邀请码。" } });
        const mode = req.body?.mode;
        if (mode !== "closed" && mode !== "open" && mode !== "invite") return void res.status(400).json({ ok: false, error: { code: "INVALID_MODE", message: "注册模式只能是关闭、开放或邀请码。" } });
        service.setMode(mode, actor.id);
        res.json({ ok: true, mode });
    });

    app.get("/api/admin/invites", (req: Request, res: Response) => {
        if (!requireAdmin(req, res)) return;
        res.json({ ok: true, items: service.list() });
    });

    app.post("/api/admin/invites", express.json({ limit: "8kb" }), (req: Request, res: Response) => {
        const actor = actorOf(req);
        if (actor?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以管理注册与邀请码。" } });
        const maxUses = Number(req.body?.maxUses);
        const expiresInDays = Number(req.body?.expiresInDays);
        const item = service.create({
            note: typeof req.body?.note === "string" ? req.body.note : undefined,
            maxUses: Number.isFinite(maxUses) ? maxUses : undefined,
            expiresInDays: Number.isFinite(expiresInDays) ? expiresInDays : undefined,
        }, actor.id);
        res.json({ ok: true, item });
    });

    app.delete("/api/admin/invites/:code", (req: Request, res: Response) => {
        const actor = actorOf(req);
        if (actor?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以管理注册与邀请码。" } });
        const ok = service.revokeInvite(String(req.params.code), actor.id);
        res.json({ ok, item: ok ? null : { code: String(req.params.code) } });
    });
}
