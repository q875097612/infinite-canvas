import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository } from "../server/users.js";
import { createShareRepository, hashPasscodeAsync, newShareToken, shareExpired, shareUsable, verifyPasscodeAsync } from "./shares.js";

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-shares-"));
    const db = SqliteStorage.openDatabase(directory);
    const user = createUserRepository(db).create({ username: "sharer", passwordHash: "x" })!;
    const other = createUserRepository(db).create({ username: "other", passwordHash: "x" })!;
    t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
    return { db, user, other, repository: createShareRepository(db) };
}

test("分享 token 是 22 位且每次不同", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newShareToken()));
    assert.equal(tokens.size, 50);
    for (const token of tokens) assert.match(token, /^[A-Za-z0-9_-]{22}$/);
});

test("验证码哈希混合服务端密钥：换个密钥就校验失败", async () => {
    const stored = await hashPasscodeAsync("123456", "pepper-a");
    assert.equal(await verifyPasscodeAsync("123456", stored, "pepper-a"), true);
    assert.equal(await verifyPasscodeAsync("123456", stored, "pepper-b"), false);
    assert.equal(await verifyPasscodeAsync("654321", stored, "pepper-a"), false);
});

test("创建后可查询，同一项目只有一个活跃链接", async (t) => {
    const { repository, user } = await fixture(t);
    const created = repository.create({ ownerId: user.id, targetId: "p_1", kind: "project", passcodeHash: null, expiresAt: null });
    assert.equal(created.token.length, 22);
    assert.equal(repository.find(created.token)?.targetId, "p_1");
    assert.equal(repository.findActive(user.id, "p_1")?.token, created.token);
    assert.equal(repository.findActive(user.id, "p_2"), null);
});

test("撤销后不再是活跃链接，也不可访问", async (t) => {
    const { repository, user, other } = await fixture(t);
    const created = repository.create({ ownerId: user.id, targetId: "p_1", kind: "project", passcodeHash: null, expiresAt: null });
    // 别人撤销不了。
    assert.equal(repository.revoke(created.token, other.id), false);
    assert.equal(repository.revoke(created.token, user.id), true);
    const found = repository.find(created.token)!;
    assert.equal(found.revoked, true);
    assert.equal(shareUsable(found), false);
    assert.equal(repository.findActive(user.id, "p_1"), null);
});

test("过期链接不可访问，未过期可访问", async (t) => {
    const { repository, user } = await fixture(t);
    const active = repository.create({ ownerId: user.id, targetId: "p_1", kind: "project", passcodeHash: null, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const expired = repository.create({ ownerId: user.id, targetId: "p_2", kind: "project", passcodeHash: null, expiresAt: new Date(Date.now() - 1_000).toISOString() });
    assert.equal(shareUsable(active), true);
    assert.equal(shareExpired(active), false);
    assert.equal(shareUsable(expired), false);
});

test("访问次数按 token 累加", async (t) => {
    const { repository, user } = await fixture(t);
    const created = repository.create({ ownerId: user.id, targetId: "p_1", kind: "project", passcodeHash: null, expiresAt: null });
    repository.recordView(created.token);
    repository.recordView(created.token);
    assert.equal(repository.find(created.token)!.views, 2);
});

test("更新访问设置不换 token", async (t) => {
    const { repository, user } = await fixture(t);
    const created = repository.create({ ownerId: user.id, targetId: "p_1", kind: "project", passcodeHash: null, expiresAt: null });
    const hash = await hashPasscodeAsync("1234", "pepper");
    repository.updateAccess(created.token, hash, null);
    const updated = repository.find(created.token)!;
    assert.equal(updated.token, created.token);
    assert.equal(updated.passcodeHash, hash);
});
