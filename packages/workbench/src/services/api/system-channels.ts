/** 系统渠道维护（管理员）。保存后服务端立即生效，不需要重启。 */

import type { ModelChannel } from "@infinite-canvas/shared/channels";

export async function fetchSystemChannels(): Promise<ModelChannel[]> {
    const response = await fetch("/api/admin/system-channels", { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("系统渠道暂时无法读取。");
    const data = (await response.json()) as { channels?: ModelChannel[] };
    return Array.isArray(data.channels) ? data.channels : [];
}

export async function saveSystemChannels(channels: ModelChannel[]): Promise<ModelChannel[]> {
    const response = await fetch("/api/admin/system-channels", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channels }),
    });
    const data = (await response.json().catch(() => null)) as { channels?: ModelChannel[]; error?: { message?: string } } | null;
    if (!response.ok) throw new Error(data?.error?.message ?? "系统渠道没有保存成功，请稍后重试。");
    return Array.isArray(data?.channels) ? data.channels : channels;
}
