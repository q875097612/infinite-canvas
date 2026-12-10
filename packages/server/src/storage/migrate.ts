import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { FsStorage, publicStorageCollections } from "./fs-storage.js";
import { SqliteStorage } from "./sqlite-storage.js";
import { createUserRepository, isValidUsername } from "../server/users.js";
import type { ModelChannel } from "@infinite-canvas/shared/channels";

const privateCollections = ["privateChannels", "privateConfig", "task"] as const;
const binaryCollections = ["images", "previews", "media"] as const;

export type MigrationReport = {
    ownerId: string;
    records: Record<string, number>;
    assets: number;
    plugins: boolean;
    channels: { system: boolean; user: boolean };
    /** 从旧 auth.json 迁出的管理员用户名；没有旧密码时为 null。 */
    admin: string | null;
};

function safeName(key: string) {
    return /^[a-z0-9_-]{1,100}$/.test(key) ? key : createHash("sha256").update(key).digest("hex");
}

/**
 * 把文件系统工作区迁移成 SQLite + blobs。
 *
 * - **先建管理员账号、再迁移数据**：数据要落在账号的真实 `id` 名下，
 *   否则登录后读的是另一个 owner，什么也看不到。
 * - 幂等：目标 `app.db` 已存在时默认拒绝，需要显式 overwrite。
 * - 迁移期间服务必须停：`FsStorage.open` 会拿排他锁，服务在跑时直接抛 WORKSPACE_LOCKED。
 * - 原目录原样保留，回退时换回 `CANVAS_STORAGE=fs` 即可。
 */
export async function migrateFsToSqlite(options: { dataDirectory: string; ownerId: string; overwrite?: boolean }): Promise<MigrationReport> {
    const dataDirectory = path.resolve(options.dataDirectory);
    const dbPath = path.join(dataDirectory, "app.db");
    if (existsSync(dbPath) && !options.overwrite) {
        throw new Error(`目标已存在 ${dbPath}；确认要覆盖请显式开启 overwrite`);
    }

    const source = await FsStorage.open(dataDirectory);
    const db = SqliteStorage.openDatabase(dataDirectory);
    const report: MigrationReport = { ownerId: options.ownerId, records: {}, assets: 0, plugins: false, channels: { system: false, user: false }, admin: null };

    try {
        // 0. 认证先行：旧 auth.json 的密码哈希变成管理员账号，数据要挂在这个账号的真实 id 下
        const authPath = path.join(dataDirectory, "auth.json");
        const raw = await readFile(authPath, "utf8").catch(() => null);
        const users = createUserRepository(db);
        let owner: { id: string; username: string } | null = null;
        if (raw) {
            const legacy = JSON.parse(raw) as { passwordHash?: unknown; secret?: unknown; secure?: unknown; user?: unknown };
            if (typeof legacy.passwordHash === "string" && legacy.passwordHash) {
                const username = typeof legacy.user === "string" && isValidUsername(legacy.user) ? legacy.user : "admin";
                const created = users.create({ username, passwordHash: legacy.passwordHash, role: "admin", mustChangePassword: false });
                if (created) {
                    owner = { id: created.id, username: created.username };
                    await writeFile(authPath, JSON.stringify({ secret: legacy.secret, secure: legacy.secure === true }, null, 2), { mode: 0o600 });
                }
            }
        }
        // 已经迁移过一次（auth.json 只剩 secret）时沿用库里最早的账号，
        // 否则重跑会把数据写到占位的 owner 名下，登录后看不到东西。
        if (!owner) {
            const existing = users.list()[0];
            if (existing) owner = { id: existing.id, username: existing.username };
        }
        if (owner) {
            report.admin = owner.username;
            report.ownerId = owner.id;
        }

        const target = SqliteStorage.open({ db, dataDirectory, ownerId: report.ownerId });

        // 1. 结构化集合（不含二进制）
        for (const collection of [...publicStorageCollections, ...privateCollections]) {
            if ((binaryCollections as readonly string[]).includes(collection)) continue;
            const records = await source.list(collection);
            for (const record of records) target.importRecord(collection, record);
            if (records.length) report.records[collection] = records.length;
        }

        // 2. 插件同步域数据：目录名即插件 id（合法 id 经过 safeName 是恒等变换）
        for (const [prefix, directory] of [["plugin", "plugins/data"], ["plugin-files", "plugins/files"]] as const) {
            for (const name of await readdir(path.join(dataDirectory, directory)).catch(() => [])) {
                const collection = `${prefix}:${name}`;
                const records = await source.list(collection);
                for (const record of records) target.importRecord(collection, record);
                if (records.length) report.records[collection] = records.length;
            }
        }

        // 3. 二进制：走 openAsset + saveAsset，mime 和文件内容都保留
        for (const collection of binaryCollections) {
            for (const record of await source.list(collection)) {
                if (record.value === null) { target.importRecord(collection, record); continue; }
                const asset = await source.openAsset(collection, record.key);
                if (!asset) continue;
                try {
                    await target.saveAsset(collection, record.key, asset.handle.createReadStream({ start: 0 }), asset.mime, "migration");
                } finally {
                    await asset.handle.close();
                }
                report.assets += 1;
            }
        }

        // 4. 插件包目录：只搬插件本身，data/files 已经进了数据库
        const pluginsSource = path.join(dataDirectory, "plugins");
        const pluginsTarget = path.join(dataDirectory, "blobs", safeName(report.ownerId), "plugins");
        if (existsSync(pluginsSource)) {
            await cp(pluginsSource, pluginsTarget, {
                recursive: true,
                force: true,
                filter: (src) => {
                    const rel = path.relative(pluginsSource, src);
                    if (rel === "data" || rel.startsWith(`data${path.sep}`)) return false;
                    if (rel === "files" || rel.startsWith(`files${path.sep}`)) return false;
                    return true;
                },
            });
            report.plugins = true;
        }

        // 5. 渠道：旧渠道整份变成系统渠道（管理员可在设置里继续编辑）。
        //    不再往管理员自己的记录里留一份副本——同 id 的两条会让页面选中状态串在一起，
        //    而且自建副本会被当成「用户渠道」，用系统渠道时跳过扣费。
        const channels = await source.read<ModelChannel[]>("privateChannels", "channels");
        if (channels?.value) {
            const shared = path.join(dataDirectory, "shared");
            await mkdir(shared, { recursive: true, mode: 0o700 });
            await writeFile(path.join(shared, "channels.json"), JSON.stringify({ channels: channels.value }, null, 2), { mode: 0o600 });
            report.channels.system = true;
            // 写一个空记录而不是不写：`/api/channels` 用记录是否存在决定是否补默认渠道。
            await target.save("privateChannels", "channels", [], "migrate");
        }

        // 6. 用量基线：配额判断读 usage 表，迁移后按实际占用写一次，否则老用户看起来是 0。
        const usage = await target.inspectUsage();
        const now = new Date().toISOString();
        db.prepare(`
            insert into usage (owner_id, bytes, updated_at) values (?, ?, ?)
            on conflict(owner_id) do update set bytes = ?, updated_at = ?
        `).run(report.ownerId, usage.contentBytes, now, usage.contentBytes, now);

        target.close();
    } finally {
        db.close();
        await source.close();
    }

    return report;
}
