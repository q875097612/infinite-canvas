import type { FileHandle } from "node:fs/promises";
import type { Readable } from "node:stream";
import type { ArchiveInstall } from "@infinite-canvas/shared/work-archive";
import type { AssetLibraryEdits } from "@infinite-canvas/shared/sync-records";
import type { PluginSyncDomainSnapshot } from "@infinite-canvas/shared/sync-data";
import type { ArchiveResource } from "@infinite-canvas/shared/work-archive";
import type { StorageEntry, StorageUsage } from "@infinite-canvas/shared/storage-inspection";
import type { StorageReference } from "@infinite-canvas/shared/resource-references";
import type { WorkspaceConfigMutation } from "@infinite-canvas/shared/workspace-config";
import type { ChatSyncRecord, ProjectDeletion, StorageChange, StorageRecord, WorkSyncRecord } from "@infinite-canvas/shared/storage-data";

/**
 * 服务端工作区存储。`FsStorage`（本地单用户）与 `SqliteStorage`（服务端多用户）
 * 都实现这套方法，路由层只依赖它，不关心底层是文件还是数据库。
 */
export interface WorkspaceStorage {
    /** 用于"打开文件夹"等桌面操作；SQLite 模式下指向 blobs 根目录。 */
    readonly directory: string;
    read<T = unknown>(collection: string, key: string): Promise<StorageRecord<T> | null>;
    list(collection: string): Promise<StorageRecord[]>;
    inspectEntries(collection: string): Promise<StorageEntry[]>;
    inspectImagePreview(key: string): Promise<{ handle: FileHandle; mime: string } | null>;
    inspectReferences(resource: ArchiveResource, signal?: AbortSignal): Promise<StorageReference[]>;
    inspectUsage(): Promise<StorageUsage>;
    cleanup(): Promise<{ files: number; bytes: number }>;
    installArchive(install: ArchiveInstall, clientId: string): Promise<void>;
    createWork(key: string, value: unknown, clientId: string): Promise<boolean>;
    compareWorkSync(key: string, expected: string | null, next: WorkSyncRecord, clientId: string): Promise<boolean>;
    writeChat(key: string, next: ChatSyncRecord | null, clientId: string, expected?: string | null): Promise<StorageRecord | false>;
    updateWorkspaceConfig(change: WorkspaceConfigMutation, clientId: string): Promise<boolean>;
    comparePluginSyncData(owner: string, domainId: string, expected: string | null, next: PluginSyncDomainSnapshot, clientId: string): Promise<boolean>;
    deleteProject(key: string, deletion: ProjectDeletion, clientId: string): Promise<StorageRecord>;
    save(collection: string, key: string, value: unknown, clientId: string): Promise<StorageRecord>;
    editAssetLibrary(edits: AssetLibraryEdits, clientId: string): Promise<void>;
    saveAsset(collection: string, key: string, source: Readable, mime: string, clientId: string): Promise<void>;
    removeAsset(collection: string, key: string, clientId: string): Promise<void>;
    openAsset(collection: string, key: string): Promise<{ handle: FileHandle; mime: string } | null>;
    subscribe(listener: (event: StorageChange) => void): () => void;
    close(): Promise<void>;
}
