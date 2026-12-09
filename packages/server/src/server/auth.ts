import crypto from "node:crypto";
import fs from "node:fs";

/**
 * 单用户访问控制：密码用 scrypt 校验，会话用 HMAC 签名 cookie。
 *
 * 设计取舍：不引入数据库和第三方依赖，token 无状态（重启不失效），
 * 改密码或改 secret 即可让所有旧会话失效。适合"只给自己用"的部署。
 */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

export const AUTH_COOKIE = "ic_session";
export const PASSWORD_ENV = "IC_AUTH_PASSWORD_HASH";
export const SECRET_ENV = "IC_AUTH_SECRET";
export const USER_ENV = "IC_AUTH_USER";
export const SECURE_ENV = "IC_AUTH_COOKIE_SECURE";

export type AuthOptions = {
    /** `hashPassword()` 的输出。 */
    passwordHash: string;
    /** HMAC 密钥，任意高熵字符串。 */
    secret: string;
    /** 登录态有效期，默认 30 天。 */
    ttlSeconds?: number;
    /** 用户名仅用于界面显示。 */
    user?: string;
    /** cookie 是否加 Secure（HTTPS 部署建议开启）。 */
    secure?: boolean;
};

export function hashPassword(password: string): string {
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
    return `scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
    const [scheme, saltPart, hashPart] = stored.split("$");
    if (scheme !== "scrypt" || !saltPart || !hashPart) return false;
    const salt = Buffer.from(saltPart, "base64url");
    const expected = Buffer.from(hashPart, "base64url");
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = crypto.scryptSync(password, salt, expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
    return crypto.timingSafeEqual(actual, expected);
}

export function createSessionToken(secret: string, ttlSeconds: number): string {
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = String(expiresAt);
    return `${payload}.${sign(secret, payload)}`;
}

export function verifySessionToken(token: string | undefined, secret: string): boolean {
    if (!token) return false;
    const separator = token.lastIndexOf(".");
    if (separator <= 0) return false;
    const payload = token.slice(0, separator);
    const signature = token.slice(separator + 1);
    if (!equalConstantTime(sign(secret, payload), signature)) return false;
    const expiresAt = Number(payload);
    return Number.isFinite(expiresAt) && expiresAt > Math.floor(Date.now() / 1000);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
    if (!header) return undefined;
    for (const part of header.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) {
            try {
                return decodeURIComponent(part.slice(index + 1).trim());
            } catch {
                return undefined;
            }
        }
    }
    return undefined;
}

export function sessionCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
    const attributes = [`${AUTH_COOKIE}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`];
    if (secure) attributes.push("Secure");
    return attributes.join("; ");
}

export function clearSessionCookie(): string {
    return `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/**
 * 从文件读取认证配置（JSON）。用于容器部署：文件内容原样读取，不受 compose 变量插值影响，
 * 也便于运维直接改密码。缺少密码或密钥时返回 undefined。
 */
export function authFromFile(file: string): AuthOptions | undefined {
    try {
        const data = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<AuthOptions> & { passwordHash?: unknown; secret?: unknown };
        if (typeof data.passwordHash !== "string" || typeof data.secret !== "string") return undefined;
        if (!data.passwordHash || !data.secret) return undefined;
        return {
            passwordHash: data.passwordHash,
            secret: data.secret,
            user: typeof data.user === "string" && data.user ? data.user : "admin",
            secure: data.secure === true,
        };
    } catch {
        return undefined;
    }
}

/** 从环境变量读取认证配置；缺少密码或密钥时返回 undefined（退回本地免登录模式）。 */
export function authFromEnv(): AuthOptions | undefined {
    const passwordHash = process.env[PASSWORD_ENV]?.trim();
    const secret = process.env[SECRET_ENV]?.trim();
    if (!passwordHash || !secret) return undefined;
    return {
        passwordHash,
        secret,
        user: process.env[USER_ENV]?.trim() || "admin",
        secure: process.env[SECURE_ENV] === "1",
    };
}

function sign(secret: string, payload: string): string {
    return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

function equalConstantTime(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}
