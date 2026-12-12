import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { StoredUser } from "./users.js";

/**
 * 管理员操作留痕。detail 只放可追溯的元数据（金额、配额、字段名），
 * 绝不写密码、密钥原文。
 */
export function writeAudit(db: DatabaseSync, actorId: string | null, action: string, targetId: string | null = null, detail: unknown = null) {
    try {
        db.prepare("insert into admin_audit (id, actor_id, action, target_id, detail, created_at) values (?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), actorId ?? "system", action, targetId, detail === null ? null : JSON.stringify(detail), new Date().toISOString());
    } catch {
        // 审计失败不能影响主流程。
    }
}

export function mountAudit(app: Express, db: DatabaseSync, actorOf: (req: Request) => StoredUser | undefined) {
    const list = db.prepare(`
        select a.id, a.actor_id as actorId, a.action, a.target_id as targetId, a.detail, a.created_at as createdAt,
               coalesce(actor.username, a.actor_id) as actorName, target.username as targetName
        from admin_audit a
        left join users actor on actor.id = a.actor_id
        left join users target on target.id = a.target_id
        order by a.created_at desc limit ?
    `);
    app.get("/api/admin/audit", (req: Request, res: Response) => {
        if (actorOf(req)?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以查看操作记录。" } });
        const requested = Number(req.query.limit);
        const limit = Number.isFinite(requested) ? Math.min(500, Math.max(1, Math.floor(requested))) : 100;
        res.json({ ok: true, items: list.all(limit) });
    });
}
