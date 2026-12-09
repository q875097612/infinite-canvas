import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { WorkspaceStorage } from "../storage/workspace-storage.js";

export function publicChannels(channels: ModelChannel[]): ModelChannel[] {
    return channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => ({ ...group, apiKey: "", hasApiKey: Boolean(group.apiKey) })) }));
}

/** 用户自己的渠道在前（可编辑），系统渠道在后（只读）。同名 id 时用户渠道优先。 */
export function mergedChannels(user: ModelChannel[], system: ModelChannel[]): ModelChannel[] {
    const owned = new Set(user.map((channel) => channel.id));
    return [...publicChannels(user), ...publicChannels(system).filter((channel) => !owned.has(channel.id)).map((channel) => ({ ...channel, source: "system" as const }))];
}

export async function saveChannels(storage: WorkspaceStorage, channels: ModelChannel[], clientId: string) {
    const previous = await storage.read<ModelChannel[]>("privateChannels", "channels");
    // 系统渠道来自 shared/channels.json，不能写回用户记录，否则会被当成自己的渠道并可编辑。
    const value = channels.filter((channel) => channel.source !== "system").map((channel) => ({ ...channel, groups: channel.groups.map((group) => {
        const saved = previous?.value?.find((item) => item.id === channel.id)?.groups.find((item) => item.id === group.id);
        if (!group.apiKey && group.hasApiKey && !saved?.apiKey) throw new StorageError("STORAGE_INVALID");
        return { ...group, apiKey: group.apiKey || (group.hasApiKey ? saved!.apiKey : ""), hasApiKey: undefined };
    }) }));
    await storage.save("privateChannels", "channels", value, clientId);
    return { channels: publicChannels(value) };
}

export async function findChannelGroup(storage: WorkspaceStorage, groupId: string, system: ModelChannel[] = []) {
    const record = await storage.read<ModelChannel[]>("privateChannels", "channels");
    for (const channel of record?.value ?? []) {
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group, source: "user" as const };
    }
    // 用户自己的渠道优先；没命中才看系统渠道——只有系统渠道扣积分。
    for (const channel of system) {
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group, source: "system" as const };
    }
    throw new Error("MODEL_CONFIG_MISSING");
}
