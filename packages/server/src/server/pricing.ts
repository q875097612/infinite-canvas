import express, { type Express, type Request, type Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { StoredUser } from "./users.js";
import { writeAudit } from "./audit.js";

/**
 * 积分单价。管理员按模型名配置，对所有用户的同名模型生效（`channel_id = '*'`）；
 * 按渠道精确覆盖留给后续后台，查询侧已经支持。
 */
export function mountPricing(app: Express, db: DatabaseSync, currentUser: (req: Request) => StoredUser | undefined) {
    const list = db.prepare("select model, credits from model_pricing where channel_id = '*' order by model");
    const upsert = db.prepare(`
        insert into model_pricing (channel_id, model, credits, unit, updated_at) values ('*', ?, ?, 'call', ?)
        on conflict (channel_id, model) do update set credits = excluded.credits, updated_at = excluded.updated_at
    `);
    const remove = db.prepare("delete from model_pricing where channel_id = '*' and model = ?");

    app.get("/api/admin/pricing", (req: Request, res: Response) => {
        if (currentUser(req)?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以查看积分定价。" } });
        res.json({ items: (list.all() as { model: string; credits: number }[]).map((row) => ({ model: row.model, credits: row.credits })) });
    });

    // 登录用户可读的定价表：生成按钮需要它算“本次预计消耗”，不含任何密钥信息。
    app.get("/api/pricing", (req: Request, res: Response) => {
        if (!currentUser(req)) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
        res.json({ items: (list.all() as { model: string; credits: number }[]).map((row) => ({ model: row.model, credits: row.credits })) });
    });

    app.put("/api/admin/pricing", express.json({ limit: "64kb" }), (req: Request, res: Response) => {
        const actor = currentUser(req);
        if (actor?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以修改积分定价。" } });
        const model = typeof req.body?.model === "string" ? req.body.model.trim() : "";
        const credits = Number(req.body?.credits);
        if (!model) return void res.status(400).json({ ok: false, error: { code: "INVALID_MODEL", message: "缺少模型名称。" } });
        if (!Number.isInteger(credits) || credits < 0 || credits > 100000) return void res.status(400).json({ ok: false, error: { code: "INVALID_CREDITS", message: "积分需为 0–100000 之间的整数。" } });
        // 0 就是免费可用（照常写一行 credits=0）；要下架模型用 DELETE 把定价清掉。
        upsert.run(model, credits, new Date().toISOString());
        writeAudit(db, actor.id, "pricing.set", model, { credits });
        res.json({ ok: true, item: { model, credits } });
    });

    // 清除定价：模型回到「未定价」，选择它的用户会被拒绝（MODEL_PRICING_MISSING）。
    app.delete("/api/admin/pricing", (req: Request, res: Response) => {
        const actor = currentUser(req);
        if (actor?.role !== "admin") return void res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以修改积分定价。" } });
        const model = typeof req.query.model === "string" ? req.query.model.trim() : "";
        if (!model) return void res.status(400).json({ ok: false, error: { code: "INVALID_MODEL", message: "缺少模型名称。" } });
        remove.run(model);
        writeAudit(db, actor.id, "pricing.clear", model);
        res.json({ ok: true, item: { model, credits: null } });
    });
}
