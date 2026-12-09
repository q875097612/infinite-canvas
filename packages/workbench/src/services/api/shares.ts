/** 分享链接：登录侧创建/撤销，公开侧只读访问。 */

import type { SharedProject, ShareExpiry, ShareSummary } from "@infinite-canvas/shared/share";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(path, {
        credentials: "same-origin",
        headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
        ...init,
    });
    const data = (await response.json().catch(() => null)) as ({ ok?: boolean; error?: { code?: string; message?: string } } & T) | null;
    if (!response.ok || data?.ok === false) {
        const error = new Error(data?.error?.message ?? "操作没有成功，请稍后重试。");
        throw Object.assign(error, { code: data?.error?.code });
    }
    return data as T;
}

export type SharePublicMeta = { title: string; hasPasscode: boolean; unlocked: boolean; createdAt: string; expiresAt: string | null };

export async function fetchShare(targetId: string): Promise<ShareSummary | null> {
    const data = await request<{ share: ShareSummary | null }>(`/api/shares?targetId=${encodeURIComponent(targetId)}`);
    return data.share;
}

/** passcode 省略表示沿用已有密码；null 表示取消密码。 */
export async function saveShare(targetId: string, settings: { passcode?: string | null; expiry: ShareExpiry | null }): Promise<ShareSummary> {
    const data = await request<{ share: ShareSummary }>("/api/shares", {
        method: "POST",
        body: JSON.stringify({ targetId, ...settings }),
    });
    return data.share;
}

export async function revokeShare(token: string): Promise<void> {
    await request(`/api/shares/${encodeURIComponent(token)}`, { method: "DELETE" });
}

export async function fetchPublicShare(token: string): Promise<SharePublicMeta> {
    const data = await request<{ share: SharePublicMeta }>(`/api/public/shares/${encodeURIComponent(token)}`);
    return data.share;
}

export async function unlockShare(token: string, passcode: string): Promise<void> {
    await request(`/api/public/shares/${encodeURIComponent(token)}/unlock`, { method: "POST", body: JSON.stringify({ passcode }) });
}

export async function fetchSharedProject(token: string): Promise<SharedProject> {
    const data = await request<{ project: SharedProject }>(`/api/public/shares/${encodeURIComponent(token)}/content`);
    return data.project;
}

export function sharedAssetUrl(token: string, collection: "images" | "previews" | "media", key: string): string {
    return `/api/public/shares/${encodeURIComponent(token)}/assets/${collection}/${encodeURIComponent(key)}`;
}
