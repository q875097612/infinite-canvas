import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type StoredUser = {
    id: string;
    username: string;
    passwordHash: string;
    role: "user" | "admin";
    createdAt: string;
    disabled: boolean;
    tokenVersion: number;
    quotaBytes: number | null;
    balance: number;
    mustChangePassword: boolean;
};

type Row = {
    id: string;
    username: string;
    password_hash: string;
    role: string;
    created_at: string;
    disabled: number;
    token_version: number;
    quota_bytes: number | null;
    balance: number;
    must_change_password: number;
};

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;

function decode(row: Row | undefined): StoredUser | null {
    if (!row) return null;
    return {
        id: row.id,
        username: row.username,
        passwordHash: row.password_hash,
        role: row.role === "admin" ? "admin" : "user",
        createdAt: row.created_at,
        disabled: row.disabled === 1,
        tokenVersion: row.token_version,
        quotaBytes: row.quota_bytes,
        balance: row.balance,
        mustChangePassword: row.must_change_password === 1,
    };
}

export function isValidUsername(username: string) {
    return USERNAME_PATTERN.test(username);
}

/**
 * 用户表访问。同步 API 与 SQLite 一样，单次查询在微秒级，
 * 所以中间件每请求查一次也能接受；缓存由调用方按需加。
 */
export function createUserRepository(db: DatabaseSync) {
    const byId = db.prepare("select * from users where id = ?");
    const byName = db.prepare("select * from users where username = ?");
    const insert = db.prepare(`
        insert into users (id, username, password_hash, role, created_at, disabled, token_version, quota_bytes, balance, must_change_password)
        values (?, ?, ?, ?, ?, 0, 1, ?, 0, ?)
    `);

    return {
        findById(id: string): StoredUser | null {
            return decode(byId.get(id) as Row | undefined);
        },

        findByUsername(username: string): StoredUser | null {
            return decode(byName.get(username) as Row | undefined);
        },

        count(): number {
            return (db.prepare("select count(*) as n from users").get() as { n: number }).n;
        },

        list(): StoredUser[] {
            return (db.prepare("select * from users order by created_at").all() as Row[]).map((row) => decode(row)!);
        },

        /** 名字已被占用时返回 null，由调用方给出提示。管理员设的临时密码要求首次登录改掉。 */
        create(input: { username: string; passwordHash: string; role?: "user" | "admin"; quotaBytes?: number | null; mustChangePassword?: boolean }): StoredUser | null {
            if (!isValidUsername(input.username)) return null;
            const id = `u_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
            try {
                insert.run(id, input.username, input.passwordHash, input.role ?? "user", new Date().toISOString(), input.quotaBytes ?? null, input.mustChangePassword === false ? 0 : 1);
            } catch (error) {
                // 只有用户名唯一约束冲突算“重名”；其它 SQL 错误必须暴露，否则会被误报成用户名被占用。
                if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) return null;
                throw error;
            }
            return this.findById(id);
        },

        /** 管理员重置密码：旧会话失效，并要求本人首次登录改掉临时密码。 */
        setPassword(id: string, passwordHash: string, options?: { requireChange?: boolean }) {
            db.prepare("update users set password_hash = ?, token_version = token_version + 1, must_change_password = ? where id = ?").run(passwordHash, options?.requireChange === false ? 0 : 1, id);
        },

        /** 用户自己改密码：清掉强制标记并推进 tokenVersion。 */
        changePassword(id: string, passwordHash: string) {
            db.prepare("update users set password_hash = ?, token_version = token_version + 1, must_change_password = 0 where id = ?").run(passwordHash, id);
        },

        setDisabled(id: string, disabled: boolean) {
            db.prepare("update users set disabled = ? where id = ?").run(disabled ? 1 : 0, id);
        },

        setQuota(id: string, quotaBytes: number | null) {
            db.prepare("update users set quota_bytes = ? where id = ?").run(quotaBytes, id);
        },

        bumpTokenVersion(id: string) {
            db.prepare("update users set token_version = token_version + 1 where id = ?").run(id);
        },

        remove(id: string) {
            db.prepare("delete from users where id = ?").run(id);
        },
    };
}

export type UserRepository = ReturnType<typeof createUserRepository>;
