/** 注册模式与邀请码（管理员）。 */

export type RegistrationMode = "closed" | "open" | "invite";

export type InviteItem = {
    code: string;
    note: string | null;
    maxUses: number;
    used: number;
    expiresAt: string | null;
    disabled: boolean;
    createdBy: string | null;
    createdAt: string;
    lastUsedAt: string | null;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(path, { credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, ...init });
    const data = (await response.json().catch(() => null)) as { ok?: boolean; error?: { message?: string } } & T;
    if (!response.ok || data?.ok === false) throw new Error(data?.error?.message ?? "操作没有成功，请稍后重试。");
    return data;
}

export async function fetchRegistrationMode(): Promise<RegistrationMode> {
    const data = await request<{ mode: RegistrationMode }>("/api/admin/registration");
    return data.mode;
}

export async function setRegistrationMode(mode: RegistrationMode): Promise<void> {
    await request("/api/admin/registration", { method: "PUT", body: JSON.stringify({ mode }) });
}

export async function listInvites(): Promise<InviteItem[]> {
    const data = await request<{ items: InviteItem[] }>("/api/admin/invites");
    return Array.isArray(data.items) ? data.items : [];
}

export async function createInvite(input: { note?: string; maxUses?: number; expiresInDays?: number }): Promise<InviteItem> {
    const data = await request<{ item: InviteItem }>("/api/admin/invites", { method: "POST", body: JSON.stringify(input) });
    return data.item;
}

export async function revokeInvite(code: string): Promise<void> {
    await request(`/api/admin/invites/${encodeURIComponent(code)}`, { method: "DELETE" });
}
