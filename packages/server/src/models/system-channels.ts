import { readFile } from "node:fs/promises";
import path from "node:path";

import { channelsSchema, type ModelChannel } from "@infinite-canvas/shared/channels";

/**
 * 系统渠道：管理员配置、所有人可用、按定价扣积分。
 * 存在 `<data>/shared/channels.json`，迁移时会从旧的私有渠道复制一份。
 *
 * 用户自己的渠道走 records 里的 privateChannels，不计费；两边合并的展示留到 P3。
 */
export async function loadSystemChannels(dataDirectory: string): Promise<ModelChannel[]> {
    const file = path.join(dataDirectory, "shared", "channels.json");
    const raw = await readFile(file, "utf8").catch(() => null);
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw) as { channels?: unknown };
        const result = channelsSchema.safeParse(parsed.channels ?? []);
        return result.success ? result.data : [];
    } catch {
        return [];
    }
}
