/**
 * 登录态客户端。会话由服务端签发 HttpOnly cookie，这里只负责读写状态。
 */

export type SessionUser = {
    id: string;
    username: string;
    role: "user" | "admin";
    /** 可用积分；服务端未启用积分时为 null。 */
    credits?: number | null;
};

export type MeResult = { status: "signed-in"; user: SessionUser } | { status: "signed-out" } | { status: "no-auth" } | { status: "unavailable" };

export type AuthConfig = { registerEnabled: boolean };

type AuthorizeResult = { ok: true; user: SessionUser } | { ok: false; message: string; code?: string };

/** 结构对不上说明前后端版本不匹配，宁可当成未登录也别带着半个身份进应用。 */
function parseUser(value: Partial<SessionUser> | undefined): SessionUser | null {
    if (typeof value?.id !== "string" || !value.id || typeof value.username !== "string" || !value.username) return null;
    return {
        id: value.id,
        username: value.username,
        role: value.role === "admin" ? "admin" : "user",
        credits: typeof value.credits === "number" ? value.credits : null,
    };
}

export async function fetchMe(): Promise<MeResult> {
    try {
        const response = await fetch("/api/auth/me", { credentials: "same-origin", headers: { accept: "application/json" } });
        if (response.status === 401) return { status: "signed-out" };
        // 404 表示服务未启用登录（本地 CLI 用法），直接放行。
        if (response.status === 404) return { status: "no-auth" };
        if (!response.ok) return { status: "unavailable" };
        const data = (await response.json()) as { user?: Partial<SessionUser> };
        const user = parseUser(data.user);
        return user ? { status: "signed-in", user } : { status: "signed-out" };
    } catch {
        return { status: "unavailable" };
    }
}

/** 注册开放与否由服务端 REGISTER_ENABLED 控制，登录页据此决定是否显示注册入口。 */
export async function fetchAuthConfig(): Promise<AuthConfig> {
    try {
        const response = await fetch("/api/auth/config", { credentials: "same-origin", headers: { accept: "application/json" } });
        if (!response.ok) return { registerEnabled: false };
        const data = (await response.json()) as { registerEnabled?: unknown };
        return { registerEnabled: data.registerEnabled === true };
    } catch {
        return { registerEnabled: false };
    }
}

async function authorize(path: "/api/auth/login" | "/api/auth/register", credentials: { username: string; password: string }): Promise<AuthorizeResult> {
    try {
        const response = await fetch(path, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(credentials),
        });
        const data = (await response.json().catch(() => null)) as { ok?: unknown; user?: Partial<SessionUser>; error?: { code?: unknown; message?: unknown } } | null;
        if (response.ok && data?.ok !== false) {
            const user = parseUser(data?.user);
            return user ? { ok: true, user } : { ok: false, message: "服务返回的数据异常，请稍后重试。" };
        }
        if (response.status === 404) return { ok: false, message: "当前服务未启用账号登录，请检查部署配置。" };
        const code = typeof data?.error?.code === "string" ? data.error.code : undefined;
        // 服务端已经把错误文案写成人话，直接透传；没有就按状态码兜底。
        const message = typeof data?.error?.message === "string" && data.error.message
            ? data.error.message
            : response.status === 401
                ? "用户名或密码不正确。"
                : "操作失败，请稍后重试。";
        return { ok: false, message, code };
    } catch {
        return { ok: false, message: "无法连接到服务，请确认程序仍在运行。" };
    }
}

export function signIn(username: string, password: string): Promise<AuthorizeResult> {
    return authorize("/api/auth/login", { username, password });
}

export function register(username: string, password: string): Promise<AuthorizeResult> {
    return authorize("/api/auth/register", { username, password });
}

export async function signOut(): Promise<void> {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
}
