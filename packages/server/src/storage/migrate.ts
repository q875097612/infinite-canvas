import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { FsStorage, publicStorageCollections } from "./fs-storage.js";
import { SqliteStorage } from "./sqlite-storage.js";
import type { ModelChannel } from "@infinite-canvas/shared/channels";

const privateCollections = ["privateChannels", "privateConfig", "task"] as const;
const binaryCollections = ["images", "previews", "media"] as const;

export type MigrationReport = {
    records: Record<string, number>;
    assets: number;
    plugins: boolean;
    channels: { system: boolean; user: boolean };
};

function safeName(key: string) {
    return /^[a-z0-9_-]{1,100}$/.test(key) ? key : createHash("sha256").update(key).digest("hex");
}

/**
 * 把文件系统工作区迁移成 SQLite + blobs。
 *
 * - 幂等：目标 `app.db` 已存在时默认拒绝，需要显式 overwrite。
 * - 迁移期间服务必须是停的：`FsStorage.open` 会拿排他锁，服务在跑时这里直接抛 WORKSPACE_LOCKED。
 * - 原目录原样保留，回退时直接换回 `CANVAS_STORAGE=fs` 即可。
 */
export async function migrateFsToSqlite(options: { dataDirectory: string; ownerId: string; overwrite?: boolean }): Promise<MigrationReport> {
    const dataDirectory = path.resolve(options.dataDirectory);
    const dbPath = path.join(dataDirectory, "app.db");
    if (existsSync(dbPath) && !options.overwrite) {
        throw new Error(`目标已存在 ${dbPath}；确认要覆盖请显式开启 overwrite`);
    }

    const source = await FsStorage.open(dataDirectory);
    const db = SqliteStorage.openDatabase(dataDirectory);
    const target = SqliteStorage.open({ db, dataDirectory, ownerId: options.ownerId });
    const report: MigrationReport = { records: {}, assets: 0, plugins: false, channels: { system: false, user: false } };

    try {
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
        const pluginsTarget = path.join(dataDirectory, "blobs", safeName(options.ownerId), "plugins");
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

        // 5. 渠道：复制一份做系统默认，同时保留在管理员自己的记录里
        const channels = await source.read<ModelChannel[]>("privateChannels", "channels");
        if (channels?.value) {
            const shared = path.join(dataDirectory, "shared");
            await mkdir(shared, { recursive: true, mode: 0o700 });
            await writeFile(path.join(shared, "channels.json"), JSON.stringify({ channels: channels.value }, null, 2), { mode: 0o600 });
            report.channels.system = true;
            target.importRecord("privateChannels", channels);
            report.channels.user = true;
        }
    } finally {
        target.close();
        db.close();
        await source.close();
    }

    return report;
}
