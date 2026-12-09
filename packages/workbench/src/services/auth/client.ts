/**
 * 登录态客户端。会话由服务端签发 HttpOnly cookie，这里只负责读写状态。
 */

export type SessionUser = { name: string };

export type MeResult = { status: "signed-in"; user: SessionUser } | { status: "signed-out" } | { status: "no-auth" } | { status: "unavailable" };

export async function fetchMe(): Promise<MeResult> {
    try {
        const response = await fetch("/api/auth/me", { credentials: "same-origin", headers: { accept: "application/json" } });
        if (response.status === 401) return { status: "signed-out" };
        // 404 表示服务未启用登录（本地 CLI 用法），直接放行。
        if (response.status === 404) return { status: "no-auth" };
        if (!response.ok) return { status: "unavailable" };
        const data = (await response.json()) as { user?: SessionUser };
        return { status: "signed-in", user: data.user ?? { name: "admin" } };
    } catch {
        return { status: "unavailable" };
    }
}

export async function signIn(password: string): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
        const response = await fetch("/api/auth/login", {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ password }),
        });
        if (response.ok) return { ok: true };
        if (response.status === 401) return { ok: false, message: "密码不正确。" };
        if (response.status === 404) return { ok: false, message: "当前服务未启用登录，请检查部署配置。" };
        return { ok: false, message: "登录失败，请稍后重试。" };
    } catch {
        return { ok: false, message: "无法连接到服务，请确认程序仍在运行。" };
    }
}

export async function signOut(): Promise<void> {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
}
