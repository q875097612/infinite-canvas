import express, { type Express, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { WorkspaceStorage } from "../storage/workspace-storage.js";
import { clearSessionCookie, verifyPasswordAsync } from "./auth.js";
import type { StoredUser, UserRepository } from "./users.js";
import { writeAudit } from "./audit.js";

/** 与 SqliteStorage / FsStorage 的目录命名保持一致。 */
function safeName(key: string) {
    return /^[a-z0-9_-]{1,100}$/.test(key) ? key : createHash("sha256").update(key).digest("hex");
}

/** 用户自己可导出的记录集合（不含任务快照这类内部数据）。 */
const exportCollections = ["projects", "works", "library", "scripts", "state", "preferences", "imageRecords", "videoRecords", "audioRecords", "agentRecords", "chats", "privateChannels", "privateConfig"];
const assetCollections = ["images", "previews", "media"];

/**
 * 账号自助：导出自己的数据、注销账号。
 * 导出只含结构化数据与素材清单，图片/视频本体不带（体积大，且资产页可单独下载）。
 */
export function mountAccount(app: Express, options: {
    db: DatabaseSync;
    dataDirectory: string;
    users: UserRepository;
    storageFor: (userId: string) => WorkspaceStorage;
    actorOf: (req: Request) => StoredUser | undefined;
}) {
    const ledger = options.db.prepare("select delta, reason, ref_id as refId, balance_after as balanceAfter, created_at as createdAt from credit_ledger where user_id = ? order by created_at");
    const usage = options.db.prepare("select bytes from usage where owner_id = ?");

    app.get("/api/account/export", async (req: Request, res: Response) => {
        const user = options.actorOf(req);
        if (!user) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
        const storage = options.storageFor(user.id);
        const records: Record<string, unknown> = {};
        for (const collection of exportCollections) {
            records[collection] = (await storage.list(collection)).map((row) => ({ key: row.key, updatedAt: row.updatedAt, value: row.value }));
        }
        const assets: Record<string, unknown> = {};
        for (const collection of assetCollections) {
            assets[collection] = (await storage.inspectEntries(collection)).map((entry) => ({ key: entry.key, name: entry.name, bytes: entry.bytes, mimeType: entry.mimeType }));
        }
        const payload = {
            exportedAt: new Date().toISOString(),
            user: { id: user.id, username: user.username, role: user.role, createdAt: user.createdAt, balance: user.balance, quotaBytes: user.quotaBytes },
            usage: { bytes: (usage.get(user.id) as { bytes: number } | undefined)?.bytes ?? 0 },
            credits: ledger.all(user.id),
            records,
            assets,
        };
        const stamp = new Date().toISOString().slice(0, 10);
        res.setHeader("content-disposition", `attachment; filename="infinite-canvas-${user.username}-${stamp}.json"`);
        res.type("application/json").send(JSON.stringify(payload, null, 2));
    });

    app.post("/api/account/delete", express.json({ limit: "8kb" }), async (req: Request, res: Response) => {
        const user = options.actorOf(req);
        if (!user) return void res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "请先登录。" } });
        const password = typeof req.body?.password === "string" ? req.body.password : "";
        if (!password || !(await verifyPasswordAsync(password, user.passwordHash))) return void res.status(400).json({ ok: false, error: { code: "INVALID_PASSWORD", message: "密码不正确，账号没有删除。" } });
        if (user.role === "admin") {
            // 最后一个管理员注销会把系统锁死。
            const remaining = options.users.list().filter((item) => item.role === "admin" && !item.disabled && item.id !== user.id);
            if (!remaining.length) return void res.status(400).json({ ok: false, error: { code: "LAST_ADMIN", message: "这是最后一个管理员账号，不能注销。请先建一个新的管理员。" } });
        }

        // 外键没有开启级联，按表手动删；records 与 blobs 不在 users 的约束里。
        const owned: [string, string][] = [["records", "owner_id"], ["tasks", "owner_id"], ["credit_ledger", "user_id"], ["shares", "owner_id"], ["usage", "owner_id"]];
        options.db.exec("begin immediate");
        try {
            for (const [table, column] of owned) options.db.prepare(`delete from ${table} where ${column} = ?`).run(user.id);
            options.db.prepare("delete from users where id = ?").run(user.id);
            options.db.exec("commit");
        } catch (error) {
            options.db.exec("rollback");
            throw error;
        }
        // 素材与插件都在该用户自己的 blobs 目录里，整目录删掉。
        await rm(path.join(options.dataDirectory, "blobs", safeName(user.id)), { recursive: true, force: true });
        // 审计记录保留，方便事后追溯（actor 已不存在时仍显示 id）。
        writeAudit(options.db, user.id, "account.delete", user.id, { username: user.username });
        res.setHeader("Set-Cookie", clearSessionCookie());
        res.json({ ok: true });
    });
}
