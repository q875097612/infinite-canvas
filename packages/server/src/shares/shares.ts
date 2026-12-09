import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { ShareSummary } from "@infinite-canvas/shared/share";
import { hashPasswordAsync, verifyPasswordAsync } from "../server/auth.js";

export type ShareRecord = {
    token: string;
    ownerId: string;
    kind: "project";
    targetId: string;
    passcodeHash: string | null;
    createdAt: string;
    expiresAt: string | null;
    revoked: boolean;
    views: number;
};

type ShareRow = {
    token: string;
    owner_id: string;
    kind: string;
    target_id: string;
    passcode_hash: string | null;
    created_at: string;
    expires_at: string | null;
    revoked: number;
    views: number;
};

/** 16 字节 base64url = 22 个字符，正好是规划里的链接长度。 */
export function newShareToken(): string {
    return randomBytes(16).toString("base64url");
}

/**
 * 4–6 位数字验证码只有一万到一百万的搜索空间，单靠 scrypt 挡不住拿到数据库后的离线爆破。
 * 哈希输入里混入服务端密钥：没有 secret 就算拖库也算不出验证码。
 */
export function hashPasscodeAsync(passcode: string, pepper: string): Promise<string> {
    return hashPasswordAsync(`${pepper}:${passcode}`);
}

export function verifyPasscodeAsync(passcode: string, stored: string, pepper: string): Promise<boolean> {
    return verifyPasswordAsync(`${pepper}:${passcode}`, stored);
}

export function shareExpired(share: Pick<ShareRecord, "expiresAt">, now = Date.now()): boolean {
    return share.expiresAt !== null && new Date(share.expiresAt).getTime() <= now;
}

export function shareUsable(share: ShareRecord, now = Date.now()): boolean {
    return !share.revoked && !shareExpired(share, now);
}

export function shareSummary(share: ShareRecord, title: string): ShareSummary {
    return {
        token: share.token,
        title,
        hasPasscode: Boolean(share.passcodeHash),
        createdAt: share.createdAt,
        expiresAt: share.expiresAt,
        views: share.views,
    };
}

export function createShareRepository(db: DatabaseSync) {
    const selectColumns = "token, owner_id, kind, target_id, passcode_hash, created_at, expires_at, revoked, views";
    const toRecord = (row: ShareRow | undefined): ShareRecord | null => row ? {
        token: row.token,
        ownerId: row.owner_id,
        kind: row.kind as "project",
        targetId: row.target_id,
        passcodeHash: row.passcode_hash,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        revoked: row.revoked === 1,
        views: row.views,
    } : null;

    const findStatement = db.prepare(`select ${selectColumns} from shares where token = ?`);
    const activeStatement = db.prepare(`select ${selectColumns} from shares where owner_id = ? and target_id = ? and kind = ? and revoked = 0 order by created_at desc limit 1`);
    const listStatement = db.prepare(`select ${selectColumns} from shares where owner_id = ? order by created_at desc`);
    const insertStatement = db.prepare("insert into shares (token, owner_id, kind, target_id, passcode_hash, created_at, expires_at, revoked, views) values (?, ?, ?, ?, ?, ?, ?, 0, 0)");
    const updateStatement = db.prepare("update shares set passcode_hash = ?, expires_at = ? where token = ?");
    const revokeStatement = db.prepare("update shares set revoked = 1 where token = ? and owner_id = ?");
    const viewStatement = db.prepare("update shares set views = views + 1 where token = ?");

    return {
        find(token: string): ShareRecord | null {
            return toRecord(findStatement.get(token) as ShareRow | undefined);
        },
        /** 同一项目只保留一个活跃链接：再分享一次改的是同一串 token。 */
        findActive(ownerId: string, targetId: string, kind: ShareRecord["kind"] = "project"): ShareRecord | null {
            return toRecord(activeStatement.get(ownerId, targetId, kind) as ShareRow | undefined);
        },
        listByOwner(ownerId: string): ShareRecord[] {
            return (listStatement.all(ownerId) as ShareRow[]).map((row) => toRecord(row)!);
        },
        create(input: { ownerId: string; targetId: string; kind: ShareRecord["kind"]; passcodeHash: string | null; expiresAt: string | null; now?: string }): ShareRecord {
            const token = newShareToken();
            const createdAt = input.now ?? new Date().toISOString();
            insertStatement.run(token, input.ownerId, input.kind, input.targetId, input.passcodeHash, createdAt, input.expiresAt);
            return {
                token,
                ownerId: input.ownerId,
                kind: input.kind,
                targetId: input.targetId,
                passcodeHash: input.passcodeHash,
                createdAt,
                expiresAt: input.expiresAt,
                revoked: false,
                views: 0,
            };
        },
        /** 已经发出去的链接不换 token，只改访问设置。 */
        updateAccess(token: string, passcodeHash: string | null, expiresAt: string | null) {
            updateStatement.run(passcodeHash, expiresAt, token);
        },
        revoke(token: string, ownerId: string): boolean {
            return Number(revokeStatement.run(token, ownerId).changes) > 0;
        },
        recordView(token: string) {
            viewStatement.run(token);
        },
    };
}

export type ShareRepository = ReturnType<typeof createShareRepository>;
