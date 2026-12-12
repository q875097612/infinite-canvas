import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream, mkdirSync } from "node:fs";
import { mkdir, open, readdir, rm, stat, statfs, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { canvasDocumentSchema, type CanvasDocument, type PluginStandaloneWork } from "@infinite-canvas/shared/canvas/schema/canvas";
import {
    canCompareChatSync, canCompareWorkSync, chatSyncBaseline, nextRecordUpdatedAt, ordinaryChatWrite, projectDeletionSchema, sameChatSyncRecord, sameWorkOwner,
    serializeCanvasDocument, serializeStandaloneWork, serializeStorageData, storedChatSyncRecord, storedWorkSyncRecord, StorageError, workSyncBaseline,
    type ChatSyncRecord, type ProjectDeletion, type StorageChange, type StorageRecord, type WorkSyncRecord,
} from "@infinite-canvas/shared/storage-data";
import { storageCategoryInfo, type StorageCategoryUsage, type StorageEntry, type StorageUsage } from "@infinite-canvas/shared/storage-inspection";
import { collectStorageReferences, collectStringValues, referenceCollections, type StorageReference } from "@infinite-canvas/shared/resource-references";
import { logger } from "../utils/logger.js";
import { archiveResourceSchema, type ArchiveInstall, type ArchiveResource } from "@infinite-canvas/shared/work-archive";
import { applyAssetEdits, assetLibraryEditsSchema, type AssetLibraryEdits } from "@infinite-canvas/shared/sync-records";
import { pluginSyncStorageKey, pluginSyncStoragePrefix, type PluginSyncDomainSnapshot } from "@infinite-canvas/shared/sync-data";
import { applyWorkspaceConfigMutation, defaultWorkspaceConfig, storedWorkspaceConfigSchema, type WorkspaceConfigMutation } from "@infinite-canvas/shared/workspace-config";
import { publicStorageCollections } from "./fs-storage.js";
import type { WorkspaceStorage } from "./workspace-storage.js";

const extensions: Record<string, string> = {
    "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg",
    "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/webm": "weba",
};

/** 与 FsStorage 保持一致：仅小写字母、数字、下划线、连字符直接用作文件名，其余取哈希。 */
function safeName(key: string) {
    return /^[a-z0-9_-]{1,100}$/.test(key) ? key : createHash("sha256").update(key).digest("hex");
}

function isBinary(collection: string) {
    return collection === "images" || collection === "previews" || collection === "media" || collection.startsWith("plugin-files:");
}

/** 二进制集合在 blobs 下的子目录。插件文件按插件 id 再分一层，和 FsStorage 的布局对齐。 */
function binaryDirectory(collection: string) {
    if (collection === "images" || collection === "previews" || collection === "media") return collection;
    if (collection.startsWith("plugin-files:")) return `plugin-files/${safeName(collection.slice("plugin-files:".length))}`;
    throw new StorageError("STORAGE_INVALID");
}

const SCHEMA = `
create table if not exists records (
  owner_id   text    not null,
  collection text    not null,
  key        text    not null,
  value      text,
  size       integer not null default 0,
  revision   integer not null default 1,
  project_id text,
  created_at text    not null,
  updated_at text    not null,
  deleted_at text,
  primary key (owner_id, collection, key)
) without rowid;
create index if not exists records_list   on records(owner_id, collection, updated_at desc) where deleted_at is null;
create index if not exists records_recent on records(owner_id, updated_at desc) where deleted_at is null;

create table if not exists users (
  id            text primary key,
  username      text not null unique collate nocase,
  password_hash text not null,
  role          text not null default 'user',
  created_at    text not null,
  disabled      integer not null default 0,
  token_version integer not null default 1,
  quota_bytes   integer,
  balance       integer not null default 0,
  must_change_password integer not null default 0
);

create table if not exists model_pricing (
  channel_id text    not null,
  model      text    not null,
  credits    integer not null,
  unit       text    not null default 'call',
  updated_at text    not null,
  primary key (channel_id, model)
);

create table if not exists tasks (
  id           text primary key,
  owner_id     text not null references users(id) on delete cascade,
  kind         text not null,
  status       text not null,
  quantity     integer not null default 1,
  succeeded    integer not null default 0,
  credits      integer not null default 0,
  unit_credits integer not null default 0,
  channel_id   text,
  model        text,
  created_at   text not null,
  updated_at   text not null
);
create index if not exists tasks_owner_status on tasks(owner_id, status);

create table if not exists shares (
  token         text primary key,
  owner_id      text not null references users(id) on delete cascade,
  kind          text not null,
  target_id     text not null,
  passcode_hash text,
  created_at    text not null,
  expires_at    text,
  revoked       integer not null default 0,
  views         integer not null default 0
);
create index if not exists shares_owner on shares(owner_id);

create table if not exists usage (
  owner_id   text primary key references users(id) on delete cascade,
  bytes      integer not null default 0,
  updated_at text not null
);

create table if not exists credit_ledger (
  id              text primary key,
  user_id         text not null references users(id) on delete cascade,
  delta           integer not null,
  reason          text not null,
  ref_id          text,
  idempotency_key text unique,
  balance_after   integer not null,
  created_at      text not null
);
create index if not exists ledger_user on credit_ledger(user_id, created_at desc);

create table if not exists admin_audit (
  id         text primary key,
  actor_id   text not null,
  action     text not null,
  target_id  text,
  detail     text,
  created_at text not null
);
create index if not exists audit_created on admin_audit(created_at desc);

create table if not exists app_settings (
  key        text primary key,
  value      text not null,
  updated_at text not null
);

create table if not exists invite_codes (
  code         text primary key,
  note         text,
  max_uses     integer not null default 1,
  used         integer not null default 0,
  expires_at   text,
  disabled     integer not null default 0,
  created_by   text,
  created_at   text not null,
  last_used_at text
);
create index if not exists invite_created on invite_codes(created_at desc);

create table if not exists orders (
  id              text primary key,
  user_id         text not null references users(id) on delete cascade,
  amount_cents    integer not null,
  credits         integer not null,
  status          text not null,
  provider        text,
  provider_txn_id text,
  created_at      text not null,
  paid_at         text
);
create index if not exists orders_user on orders(user_id, created_at desc);
create unique index if not exists orders_provider_txn on orders(provider, provider_txn_id) where provider_txn_id is not null;
`;

type Row = { key: string; value: string | null; project_id: string | null; updated_at: string; deleted_at: string | null };

/**
 * 服务端多用户存储：结构化记录进 SQLite，二进制原件留文件系统。
 *
 * 每个用户一个实例（构造时绑定 ownerId），但共享同一个 DatabaseSync 连接——
 * 这样 DatabaseSync 的同步写天然串行，也不需要引入连接池。
 */
export class SqliteStorage implements WorkspaceStorage {
    private queue: Promise<unknown> = Promise.resolve();
    private listeners = new Set<(event: StorageChange) => void>();
    private closing = false;

    private constructor(
        private readonly db: DatabaseSync,
        private readonly ownerId: string,
        readonly directory: string,
        private readonly blobs: string,
    ) {}

    static open(options: { db: DatabaseSync; dataDirectory: string; ownerId: string }): SqliteStorage {
        // directory 指向该用户自己的 blobs 目录：插件（directory/plugins）、诊断日志
        // （directory/private/...）和"打开文件夹"都按用户隔离，不需要另外传路径。
        const blobs = path.join(options.dataDirectory, "blobs", safeName(options.ownerId));
        return new SqliteStorage(options.db, options.ownerId, blobs, blobs);
    }

    /** 建表是幂等的，可以每次启动跑。 */
    static migrate(db: DatabaseSync) {
        db.exec(SCHEMA);
        // 早期版本的 tasks 表没有计费列，这里补齐（SQLite 没有 add column if not exists）。
        const columns = new Set((db.prepare("pragma table_info(tasks)").all() as { name: string }[]).map((row) => row.name));
        const additions = [["credits", "integer not null default 0"], ["unit_credits", "integer not null default 0"], ["channel_id", "text"], ["model", "text"]] as const;
        for (const [name, definition] of additions) {
            if (!columns.has(name)) db.exec(`alter table tasks add column ${name} ${definition}`);
        }
        // 分享的浏览量是后加的列，老库补上。
        const shareColumns = new Set((db.prepare("pragma table_info(shares)").all() as { name: string }[]).map((row) => row.name));
        if (!shareColumns.has("views")) db.exec("alter table shares add column views integer not null default 0");
        // 首次登录强制改密也是后加的。
        const userColumns = new Set((db.prepare("pragma table_info(users)").all() as { name: string }[]).map((row) => row.name));
        if (!userColumns.has("must_change_password")) db.exec("alter table users add column must_change_password integer not null default 0");
    }

    /** 打开（或创建）数据目录下的 app.db，并应用 schema。 */
    static openDatabase(dataDirectory: string): DatabaseSync {
        // SQLite 只会创建文件，不会创建父目录。
        mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
        const db = new DatabaseSync(path.join(dataDirectory, "app.db"));
        db.exec("pragma journal_mode = WAL");
        db.exec("pragma busy_timeout = 5000");
        SqliteStorage.migrate(db);
        return db;
    }

    /** 迁移专用：把一条已有记录原样写入，不做业务校验（源数据已经过校验）。 */
    importRecord(collection: string, record: StorageRecord) {
        this.write(collection, record, "migration");
    }

    // ---------- 记录读写 ----------

    private decode(row: Row | undefined): StorageRecord | null {
        if (!row) return null;
        return {
            key: row.key,
            value: row.value === null ? null : JSON.parse(row.value),
            ...(row.project_id ? { projectId: row.project_id } : {}),
            ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}),
            ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
        };
    }

    async read<T = unknown>(collection: string, key: string) {
        const row = this.db.prepare("select key, value, project_id, updated_at, deleted_at from records where owner_id = ? and collection = ? and key = ?").get(this.ownerId, collection, key) as Row | undefined;
        return this.decode(row) as StorageRecord<T> | null;
    }

    async list(collection: string) {
        const rows = this.db.prepare("select key, value, project_id, updated_at, deleted_at from records where owner_id = ? and collection = ? order by updated_at").all(this.ownerId, collection) as Row[];
        return rows.map((row) => this.decode(row)!);
    }

    private write(collection: string, record: StorageRecord, clientId: string) {
        const now = new Date().toISOString();
        const updatedAt = record.updatedAt ?? now;
        const value = record.value === null ? null : JSON.stringify(record.value);
        const size = value === null ? 0 : Buffer.byteLength(value, "utf8");
        this.db.prepare(`
            insert into records (owner_id, collection, key, value, size, revision, project_id, created_at, updated_at, deleted_at)
            values (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
            on conflict(owner_id, collection, key) do update set
                value      = excluded.value,
                size       = excluded.size,
                revision   = records.revision + 1,
                project_id = excluded.project_id,
                updated_at = excluded.updated_at,
                deleted_at = excluded.deleted_at
        `).run(this.ownerId, collection, record.key, value, size, record.projectId ?? null, now, updatedAt, record.deletedAt ?? null);
        this.notify(collection, record.key, clientId);
        return record;
    }

    private notify(collection: string, key: string, clientId: string) {
        const event = { collection, key, clientId };
        for (const listener of this.listeners) {
            try { listener(event); }
            catch (error) { logger.error("存储变更通知失败", { collection, key, error }); }
        }
    }

    private commit<T>(operation: () => Promise<T>) {
        if (this.closing) return Promise.reject(new StorageError("STORAGE_UNAVAILABLE"));
        const pending = this.queue.then(operation);
        this.queue = pending.catch(() => undefined);
        return pending;
    }

    private replace(collection: string, record: StorageRecord, clientId: string) {
        return Promise.resolve(this.write(collection, record, clientId));
    }

    // ---------- 二进制 ----------

    private binaryPath(collection: string, key: string, mime: string) {
        const ext = extensions[mime] ?? "bin";
        return path.join(this.blobs, binaryDirectory(collection), `${safeName(key)}.${ext}`);
    }

    private async writeAsset(collection: string, key: string, source: Readable, mime: string, clientId: string) {
        if (!isBinary(collection)) throw new StorageError("STORAGE_INVALID");
        const target = this.binaryPath(collection, key, mime);
        const temporary = `${target}.${randomUUID()}.tmp`;
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        try {
            await pipeline(source, createWriteStream(temporary, { mode: 0o600 }));
            const { size } = await stat(temporary);
            // 同名替换只算增量；换了 mime 时旧路径也要删掉。
            const previous = await this.read<{ mime: string }>(collection, key);
            const previousPath = previous?.value ? this.binaryPath(collection, key, previous.value.mime) : null;
            const previousSize = previousPath ? await stat(previousPath).then((info) => info.size).catch(() => 0) : 0;
            this.assertQuota(size - previousSize);
            if (previousPath && previousPath !== target) await rm(previousPath, { force: true });
            await rm(target, { force: true });
            await import("node:fs/promises").then(({ rename }) => rename(temporary, target));
            this.adjustUsage(size - previousSize);
        } finally {
            await rm(temporary, { force: true });
        }
        this.write(collection, { key, value: { mime } }, clientId);
    }

    saveAsset(collection: string, key: string, source: Readable, mime: string, clientId: string) {
        return this.commit(() => this.writeAsset(collection, key, source, mime, clientId));
    }

    removeAsset(collection: string, key: string, clientId: string) {
        return this.commit(async () => {
            if (!isBinary(collection)) throw new StorageError("STORAGE_INVALID");
            const record = await this.read<{ mime: string }>(collection, key);
            // 记录软删，原件直接删——原件只被这条记录引用，留着没有意义。
            this.write(collection, { key, value: null, deletedAt: new Date().toISOString() }, clientId);
            if (!record?.value) return;
            const file = this.binaryPath(collection, key, record.value.mime);
            const size = await stat(file).then((info) => info.size).catch(() => 0);
            await rm(file, { force: true });
            this.adjustUsage(-size);
        });
    }

    // ---------- 配额 ----------

    /** 没有账号行（本地单用户模式）或没设配额时不限制。 */
    private assertQuota(delta: number) {
        if (delta <= 0) return;
        const row = this.db.prepare("select quota_bytes as quota, coalesce((select bytes from usage where owner_id = users.id), 0) as used from users where id = ?").get(this.ownerId) as { quota: number | null; used: number } | undefined;
        if (!row || row.quota === null) return;
        if (row.used + delta > row.quota) throw new StorageError("STORAGE_QUOTA_EXCEEDED");
    }

    private adjustUsage(delta: number) {
        if (delta === 0) return;
        const now = new Date().toISOString();
        this.db.prepare(`
            insert into usage (owner_id, bytes, updated_at) values (?, max(0, ?), ?)
            on conflict(owner_id) do update set bytes = max(0, bytes + ?), updated_at = ?
        `).run(this.ownerId, delta, now, delta, now);
    }

    async openAsset(collection: string, key: string) {
        if (!isBinary(collection)) throw new StorageError("STORAGE_INVALID");
        const record = await this.read<{ mime: string }>(collection, key);
        if (!record?.value) return null;
        return { handle: await open(this.binaryPath(collection, key, record.value.mime), constants.O_RDONLY | constants.O_NOFOLLOW), mime: record.value.mime };
    }

    // ---------- 业务写入：校验逻辑与 FsStorage 保持一致 ----------

    save(collection: string, key: string, value: unknown, clientId: string): Promise<StorageRecord> {
        if (isBinary(collection)) return Promise.reject(new StorageError("STORAGE_INVALID"));
        if (collection === "projects" && value === null) return this.deleteProject(key, {}, clientId);
        if (collection === "chats") return this.writeChat(key, value === null ? null : storedChatSyncRecord({ key, value: structuredClone(value) }), clientId).then((record) => {
            if (!record) throw new StorageError("STORAGE_INVALID");
            return record;
        });
        return this.commit(async () => {
            let updatedAt: string | undefined;
            if (collection === "projects" && value !== null) {
                const result = canvasDocumentSchema.safeParse(value);
                if (!result.success || result.data.id !== key) throw new StorageError("STORAGE_INVALID");
                value = serializeCanvasDocument(value as CanvasDocument);
            } else if (collection === "works" && value !== null) {
                const work = serializeStandaloneWork(key, value);
                const previous = await this.read<PluginStandaloneWork>(collection, key);
                if (previous?.value && !sameWorkOwner(previous.value, work)) throw new StorageError("STORAGE_INVALID");
                value = work;
                updatedAt = nextRecordUpdatedAt(previous?.updatedAt);
            } else if (collection !== "library" && !collection.startsWith("plugin:") && !(collection === "privateConfig" && key === "workspace")) value = serializeStorageData(value);
            return this.write(collection, { key, value, ...(updatedAt && { updatedAt }), ...(value === null && { deletedAt: new Date().toISOString() }) }, clientId);
        });
    }

    deleteProject(key: string, deletion: ProjectDeletion, clientId: string) {
        return this.commit(async () => {
            if (!projectDeletionSchema.safeParse(deletion).success || (deletion.expectedDocument && deletion.expectedDocument.id !== key)) throw new StorageError("STORAGE_INVALID");
            const current = await this.read<CanvasDocument>("projects", key);
            if (deletion.deletedAt !== undefined) {
                if (current && (current.deletedAt === deletion.deletedAt || Date.parse(current.value?.updatedAt ?? current.deletedAt!) > Date.parse(deletion.deletedAt))) return current;
            } else if (current && (current.value === null || (deletion.expectedDocument !== undefined && !isDeepStrictEqual(deletion.expectedDocument, current.value)))) {
                return current;
            }
            return this.write("projects", { key, value: null, deletedAt: deletion.deletedAt ?? new Date().toISOString() }, clientId);
        });
    }

    createWork(key: string, value: unknown, clientId: string) {
        const work = serializeStandaloneWork(key, value);
        return this.commit(async () => {
            const previous = (await this.read<PluginStandaloneWork>("works", key))?.value;
            if (previous) return sameWorkOwner(previous, work) && previous.title === work.title;
            this.write("works", { key, value: work, updatedAt: nextRecordUpdatedAt() }, clientId);
            return true;
        });
    }

    compareWorkSync(key: string, expected: string | null, next: WorkSyncRecord, clientId: string) {
        if (key !== next.id) throw new StorageError("STORAGE_INVALID");
        return this.commit(async () => {
            const record = await this.read<PluginStandaloneWork>("works", key);
            const current = record?.value == null ? null : storedWorkSyncRecord(key, record.value, record.updatedAt);
            const digest = current && createHash("sha256").update(workSyncBaseline(current)).digest("hex");
            if (digest !== expected || !canCompareWorkSync(current, current, next)) return false;
            this.write("works", { key, value: next.work, updatedAt: next.updatedAt }, clientId);
            return true;
        });
    }

    writeChat(key: string, next: ChatSyncRecord | null, clientId: string, expected?: string | null) {
        if (next && next.id !== key) throw new StorageError("STORAGE_INVALID");
        return this.commit(async (): Promise<StorageRecord | false> => {
            const raw = await this.read("chats", key);
            const current = raw && storedChatSyncRecord(raw);
            let record = next;
            if (expected !== undefined) {
                const digest = current && createHash("sha256").update(chatSyncBaseline(current)).digest("hex");
                if (!next || expected !== digest || !canCompareChatSync(current, current, next)) return false;
                if (next.thread && (await this.read<CanvasDocument>("projects", next.projectId))?.value?.id !== next.projectId) return false;
            } else record = ordinaryChatWrite(current, next);
            if (record && (!current || !sameChatSyncRecord(current, record))) {
                return this.write("chats", { key, value: record.thread, ...(!record.thread && { projectId: record.projectId, deletedAt: record.updatedAt }) }, clientId);
            }
            return raw ?? { key, value: null };
        });
    }

    updateWorkspaceConfig(change: WorkspaceConfigMutation, clientId: string) {
        return this.commit(async () => {
            const previous = await this.read("privateConfig", "workspace");
            const parsed = storedWorkspaceConfigSchema.safeParse(previous?.value ?? defaultWorkspaceConfig);
            if (!parsed.success) throw new StorageError("STORAGE_INVALID");
            const next = applyWorkspaceConfigMutation(parsed.data, change);
            if (!next) return false;
            this.write("privateConfig", { key: "workspace", value: next }, clientId);
            return true;
        });
    }

    comparePluginSyncData(owner: string, domainId: string, expected: string | null, next: PluginSyncDomainSnapshot, clientId: string) {
        return this.commit(async () => {
            if (!domainId.startsWith(owner + ":")) throw new StorageError("STORAGE_INVALID");
            const collection = "plugin:" + owner, key = pluginSyncStorageKey(domainId);
            const current = (await this.read<PluginSyncDomainSnapshot>(collection, key))?.value;
            const digest = current == null ? null : createHash("sha256").update(JSON.stringify(current)).digest("hex");
            if (digest !== expected) return false;
            if (current && current.dataVersion !== next.dataVersion) throw new StorageError("STORAGE_INVALID");
            this.write(collection, { key, value: next }, clientId);
            return true;
        });
    }

    editAssetLibrary(edits: AssetLibraryEdits, clientId: string) {
        const change = assetLibraryEditsSchema.safeParse(structuredClone(edits));
        if (!change.success) return Promise.reject(new StorageError("STORAGE_INVALID"));
        return this.commit(async () => {
            const current = await this.read("library", "state");
            this.write("library", { key: "state", value: applyAssetEdits(current?.value ?? null, change.data) }, clientId);
        });
    }

    installArchive(install: ArchiveInstall, clientId: string) {
        return this.commit(async () => {
            const { target } = install;
            const [collection, key] = target.kind === "canvas" ? ["projects", target.document.id] : ["works", target.work.workId];
            if ((await this.read(collection, key))?.value) return;
            for (const { resource, blob } of install.files) {
                const owner = resource.collection === "plugin-files" ? `plugin-files:${resource.owner}` : resource.collection;
                await this.writeAsset(owner, resource.key, Readable.from(Buffer.from(await blob.arrayBuffer())), blob.type, clientId);
            }
            if (target.kind === "canvas") {
                for (const thread of target.threads) this.write("chats", { key: thread.id, value: thread }, clientId);
                this.write(collection, { key, value: serializeCanvasDocument(target.document) }, clientId);
            } else this.write(collection, { key, value: serializeStandaloneWork(key, target.work), updatedAt: nextRecordUpdatedAt() }, clientId);
        });
    }

    // ---------- 盘点 ----------

    async inspectEntries(collection: string) {
        if (!publicStorageCollections.some((name) => name === collection)) throw new StorageError("STORAGE_INVALID");
        const records = (await this.list(collection)).filter((record) => record.value !== null);
        return Promise.all(records.map(async (record): Promise<StorageEntry> => {
            const binary = isBinary(collection);
            const mime = binary ? (record.value as { mime: string }).mime : null;
            const bytes = binary ? (await stat(this.binaryPath(collection, record.key, mime!))).size : Buffer.byteLength(JSON.stringify(record), "utf8");
            return { key: record.key, name: record.key, bytes, mimeType: mime };
        }));
    }

    inspectImagePreview(key: string) {
        return this.openAsset("previews", key);
    }

    async inspectReferences(resource: ArchiveResource, signal?: AbortSignal) {
        if (!archiveResourceSchema.safeParse(resource).success) throw new StorageError("STORAGE_INVALID");
        const references: StorageReference[] = [];
        for (const collection of referenceCollections(resource)) {
            signal?.throwIfAborted();
            const rows = collection === "library" ? [await this.read("library", "state")] : await this.list(collection);
            for (const row of rows) if (row) references.push(...collectStorageReferences(resource, collection, row.key, row.value));
        }
        signal?.throwIfAborted();
        return references;
    }

    async inspectUsage(): Promise<StorageUsage> {
        const categories: StorageCategoryUsage[] = [];
        for (const id of publicStorageCollections) {
            const records = (await this.list(id)).filter((record) => record.value !== null);
            const bytes = records.reduce((sum, record) => sum + Buffer.byteLength(JSON.stringify(record.value), "utf8"), 0)
                + (isBinary(id) ? await directorySize(path.join(this.blobs, binaryDirectory(id))) : 0);
            categories.push({ id, ...storageCategoryInfo[id], bytes, records: records.length });
        }
        const privateBytes = await this.collectionBytes(["privateConfig", "privateChannels", "task"]);
        categories.push({ id: "private", ...storageCategoryInfo.private, bytes: privateBytes.bytes, records: privateBytes.records });
        const plugin = this.db.prepare("select count(*) as n, coalesce(sum(size), 0) as b from records where owner_id = ? and (collection like 'plugin:%' or collection like 'plugin-files:%') and deleted_at is null").get(this.ownerId) as { n: number; b: number };
        const pluginFiles = await directorySize(path.join(this.blobs, "plugin-files"));
        categories.push({ id: "pluginPackages", ...storageCategoryInfo.pluginPackages, bytes: plugin.b + pluginFiles, records: plugin.n });
        const disk = await statfs(this.directory).catch(() => null);
        return {
            scope: "workspace",
            categories: [...categories, { id: "other", ...storageCategoryInfo.other, bytes: 0, records: 0 }],
            contentBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
            usedBytes: disk ? (disk.blocks - disk.bfree) * disk.bsize : 0,
            totalBytes: disk ? disk.blocks * disk.bsize : 0,
            availableBytes: disk ? disk.bavail * disk.bsize : 0,
        };
    }

    private async collectionBytes(collections: string[]) {
        let bytes = 0, records = 0;
        for (const collection of collections) {
            const rows = (await this.list(collection)).filter((record) => record.value !== null);
            bytes += rows.reduce((sum, record) => sum + Buffer.byteLength(JSON.stringify(record.value), "utf8"), 0);
            records += rows.length;
        }
        return { bytes, records };
    }

    /** 删除没有被任何记录引用的原件，返回删除的文件数与字节数。 */
    cleanup() {
        return this.commit(async () => {
            const used = new Set<string>();
            const rows = this.db.prepare("select key, value from records where owner_id = ? and collection not in ('images','previews','media')").all(this.ownerId) as { key: string; value: string | null }[];
            for (const row of rows) if (row.value !== null) collectStringValues(JSON.parse(row.value), used);
            let files = 0, bytes = 0;
            for (const collection of ["images", "previews", "media"]) {
                for (const record of await this.list(collection)) {
                    if (record.value === null || used.has(record.key)) continue;
                    const mime = (record.value as { mime: string }).mime;
                    const target = this.binaryPath(collection, record.key, mime);
                    bytes += await stat(target).then((info) => info.size).catch(() => 0);
                    files += 1;
                    await rm(target, { force: true });
                    this.db.prepare("delete from records where owner_id = ? and collection = ? and key = ?").run(this.ownerId, collection, record.key);
                }
            }
            // plugin-files 的引用 collectStringValues 覆盖不到，单独按目录清理留到后续版本。
            return { files, bytes };
        });
    }

    subscribe(listener: (event: StorageChange) => void) {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    async close() {
        this.closing = true;
        await this.queue;
        this.listeners.clear();
    }
}

async function directorySize(directory: string): Promise<number> {
    let total = 0;
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        const target = path.join(directory, entry.name);
        total += entry.isDirectory() ? await directorySize(target) : await stat(target).then((info) => info.size).catch(() => 0);
    }
    return total;
}
