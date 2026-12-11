import type { Express, Request, Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { StoredUser } from "./users.js";

/**
 * 管理员用量统计：按天 / 用户 / 模型聚合任务数、成功失败和已结算积分。
 * 数据来源是 tasks 表（提交时写、完成时更新），不含正文内容。
 */
export function mountUsage(app: Express, db: DatabaseSync, actorOf: (req: Request) => StoredUser | undefined) {
    // status: completed = 成功；failed / interrupted = 失败；running / paused 视为进行中。
    const totals = db.prepare(`
        select count(*) as tasks,
               coalesce(sum(case when status = 'completed' then 1 else 0 end), 0) as succeeded,
               coalesce(sum(case when status in ('failed', 'interrupted') then 1 else 0 end), 0) as failed,
               coalesce(sum(credits), 0) as credits
        from tasks where created_at >= ?
    `);
    const daily = db.prepare(`
        select substr(created_at, 1, 10) as date,
               count(*) as tasks,
               coalesce(sum(case when status = 'completed' then 1 else 0 end), 0) as succeeded,
               coalesce(sum(case when status in ('failed', 'interrupted') then 1 else 0 end), 0) as failed,
               coalesce(sum(credits), 0) as credits
        from tasks where created_at >= ?
        group by date order by date
    `);
    const byUser = db.prepare(`
        select t.owner_id as userId, coalesce(u.username, t.owner_id) as username,
               count(*) as tasks,
               coalesce(sum(case when t.status = 'completed' then 1 else 0 end), 0) as succeeded,
               coalesce(sum(case when t.status in ('failed', 'interrupted') then 1 else 0 end), 0) as failed,
               coalesce(sum(t.credits), 0) as credits,
               max(t.updated_at) as lastAt
        from tasks t left join users u on u.id = t.owner_id
        where t.created_at >= ?
        group by t.owner_id order by credits desc, tasks desc
    `);
    const byModel = db.prepare(`
        select model, kind,
               count(*) as tasks,
               coalesce(sum(case when status = 'completed' then 1 else 0 end), 0) as succeeded,
               coalesce(sum(case when status in ('failed', 'interrupted') then 1 else 0 end), 0) as failed,
               coalesce(sum(credits), 0) as credits
        from tasks where created_at >= ?
        group by model, kind order by credits desc, tasks desc
    `);

    app.get("/api/admin/usage", (req: Request, res: Response) => {
        if (actorOf(req)?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以查看用量统计。" } });
        const requested = Number(req.query.days);
        const days = Number.isFinite(requested) ? Math.min(90, Math.max(1, Math.floor(requested))) : 14;
        const since = new Date(Date.now() - days * 86_400_000).toISOString();
        const total = totals.get(since) as { tasks: number; succeeded: number; failed: number; credits: number };
        res.json({
            ok: true,
            days,
            totals: total,
            daily: daily.all(since),
            users: byUser.all(since),
            models: byModel.all(since),
        });
    });
}
