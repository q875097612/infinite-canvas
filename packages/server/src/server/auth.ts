import crypto from "node:crypto";
import fs from "node:fs";

/**
 * 访问控制：密码用 scrypt 校验，会话用 HMAC 签名 cookie。
 *
 * 多用户版本：`AuthOptions` 只保留全局签名密钥；账号与密码哈希存在 users 表，
 * 会话 token 带 userId 和 tokenVersion——改密码或强制下线时把 tokenVersion +1，
 * 旧会话立即失效，不需要维护会话表。
 */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

export const AUTH_COOKIE = "ic_session";
export const SECRET_ENV = "IC_AUTH_SECRET";
export const SECURE_ENV = "IC_AUTH_COOKIE_SECURE";

export const DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60;

export type AuthOptions = {
    /** HMAC 密钥，任意高熵字符串。 */
    secret: string;
    /** 登录态有效期，默认 30 天。 */
    ttlSeconds?: number;
    /** cookie 是否加 Secure（HTTPS 部署建议开启）。 */
    secure?: boolean;
};

export type SessionPayload = { userId: string; tokenVersion: number };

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

/** 登录路径专用：同步 scrypt 会阻塞事件循环 50–100ms，并发登录时所有请求一起卡。 */
export function hashPasswordAsync(password: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const salt = crypto.randomBytes(16);
        crypto.scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, (error, key) => {
            if (error) reject(error);
            else resolve(`scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`);
        });
    });
}

export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
    return new Promise((resolve) => {
        const [scheme, saltPart, hashPart] = stored.split("$");
        if (scheme !== "scrypt" || !saltPart || !hashPart) return resolve(false);
        const salt = Buffer.from(saltPart, "base64url");
        const expected = Buffer.from(hashPart, "base64url");
        if (salt.length === 0 || expected.length === 0) return resolve(false);
        crypto.scrypt(password, salt, expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, (error, key) => {
            if (error) return resolve(false);
            resolve(key.length === expected.length && crypto.timingSafeEqual(key, expected));
        });
    });
}

export function createSessionToken(secret: string, userId: string, tokenVersion: number, ttlSeconds: number): string {
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = `${userId}.${tokenVersion}.${expiresAt}`;
    return `${payload}.${sign(secret, payload)}`;
}

export function verifySessionToken(token: string | undefined, secret: string): SessionPayload | null {
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 4) return null;
    const [userId, version, expires, signature] = parts;
    if (!userId || !version || !expires) return null;
    const payload = `${userId}.${version}.${expires}`;
    if (!equalConstantTime(sign(secret, payload), signature)) return null;
    const expiresAt = Number(expires);
    if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return null;
    return { userId, tokenVersion: Number(version) };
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

export function randomSecret(): string {
    return crypto.randomBytes(32).toString("base64url");
}

/**
 * 从文件读取签名密钥（JSON）。只放 secret 这类全局配置；
 * 账号和密码哈希在数据库里，不受 compose 变量插值影响。
 */
export function authFromFile(file: string): AuthOptions | undefined {
    try {
        const data = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<AuthOptions> & { secret?: unknown };
        if (typeof data.secret !== "string" || !data.secret) return undefined;
        return { secret: data.secret, secure: data.secure === true, ttlSeconds: typeof data.ttlSeconds === "number" ? data.ttlSeconds : undefined };
    } catch {
        return undefined;
    }
}

/** 从环境变量读取签名密钥；缺少时返回 undefined（退回本地免登录模式）。 */
export function authFromEnv(): AuthOptions | undefined {
    const secret = process.env[SECRET_ENV]?.trim();
    if (!secret) return undefined;
    return { secret, secure: process.env[SECURE_ENV] === "1" };
}

function sign(secret: string, payload: string): string {
    return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

function equalConstantTime(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}
