/** 管理员用户管理接口。所有请求都由服务端校验 admin 角色。 */

export type AdminUser = {
    id: string;
    username: string;
    role: "user" | "admin";
    createdAt: string;
    disabled: boolean;
    quotaBytes: number | null;
    balance: number;
    available: number;
    usedBytes: number;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(path, { credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, ...init });
    const data = (await response.json().catch(() => null)) as { ok?: boolean; error?: { message?: string } } & T;
    if (!response.ok || data?.ok === false) throw new Error(data?.error?.message ?? "操作没有成功，请稍后重试。");
    return data;
}

export async function listUsers(): Promise<AdminUser[]> {
    const data = await request<{ items: AdminUser[] }>("/api/admin/users");
    return Array.isArray(data.items) ? data.items : [];
}

export async function grantCredits(id: string, amount: number): Promise<{ balance: number; available: number }> {
    return request<{ balance: number; available: number }>(`/api/admin/users/${encodeURIComponent(id)}/grant`, { method: "POST", body: JSON.stringify({ amount }) });
}

export async function updateUser(id: string, patch: { disabled?: boolean; quotaBytes?: number | null }): Promise<{ user: AdminUser }> {
    return request<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function resetPassword(id: string, password: string): Promise<void> {
    await request(`/api/admin/users/${encodeURIComponent(id)}/password`, { method: "POST", body: JSON.stringify({ password }) });
}
