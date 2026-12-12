import express, { type Express, type Request, type Response } from "express";
import type { DatabaseSync } from "node:sqlite";

import { channelsSchema, type ModelChannel } from "@infinite-canvas/shared/channels";
import type { StoredUser } from "./users.js";
import { writeAudit } from "./audit.js";

/**
 * 系统渠道维护：管理员在设置里直接编辑，保存后写 `shared/channels.json` 并原地生效。
 * 这里返回明文密钥——只有管理员能拿到，前端编辑需要它。
 */
export function mountAdminChannels(app: Express, options: { current: () => ModelChannel[]; save: (channels: ModelChannel[]) => Promise<void>; actorOf: (req: Request) => StoredUser | undefined; database?: DatabaseSync }) {
    const requireAdmin = (req: Request, res: Response) => {
        const actor = options.actorOf(req);
        if (!actor) { res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } }); return false; }
        if (actor.role !== "admin") { res.status(403).json({ ok: false, error: { code: "FORBIDDEN", message: "只有管理员可以维护系统渠道。" } }); return false; }
        return true;
    };

    app.get("/api/admin/system-channels", (req: Request, res: Response) => {
        if (!requireAdmin(req, res)) return;
        res.json({ channels: options.current() });
    });

    app.put("/api/admin/system-channels", express.json({ limit: "256kb" }), async (req: Request, res: Response) => {
        const actor = options.actorOf(req);
        if (!requireAdmin(req, res)) return;
        const parsed = channelsSchema.safeParse(req.body?.channels);
        if (!parsed.success) return void res.status(400).json({ ok: false, error: { code: "INVALID_CHANNELS", message: "渠道配置格式不正确。" } });
        // source 是合并展示时的标记，不写进文件。
        const channels = parsed.data.map(({ source: _source, ...channel }) => channel);
        try {
            await options.save(channels);
        } catch {
            return void res.status(500).json({ ok: false, error: { code: "SAVE_FAILED", message: "系统渠道没有保存成功，请检查数据目录权限。" } });
        }
        // 只记渠道 id 与数量，密钥不进日志。
        if (options.database && actor) writeAudit(options.database, actor.id, "channels.save", null, { channels: channels.map((channel) => channel.id) });
        res.json({ ok: true, channels });
    });
}
