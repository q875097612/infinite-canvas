import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { channelsSchema, type ModelChannel } from "@infinite-canvas/shared/channels";

/**
 * 系统渠道：管理员配置、所有人可用、按定价扣积分。
 * 存在 `<data>/shared/channels.json`，迁移时会从旧的私有渠道复制一份。
 *
 * 用户自己的渠道走 records 里的 privateChannels，不计费；两边合并的展示在 `/api/channels`。
 */
export async function loadSystemChannels(dataDirectory: string): Promise<ModelChannel[]> {
    const file = path.join(dataDirectory, "shared", "channels.json");
    const raw = await readFileOrNull(file);
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw) as { channels?: unknown };
        const result = channelsSchema.safeParse(parsed.channels ?? []);
        return result.success ? result.data : [];
    } catch {
        return [];
    }
}

/** 原子写入：先写临时文件再改名，避免管理面板保存到一半留下坏文件。 */
export async function saveSystemChannels(dataDirectory: string, channels: ModelChannel[]) {
    const directory = path.join(dataDirectory, "shared");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, "channels.json");
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ channels }, null, 2), { mode: 0o600 });
    await rename(temporary, file);
}

async function readFileOrNull(file: string) {
    try {
        return await (await import("node:fs/promises")).readFile(file, "utf8");
    } catch {
        return null;
    }
}
