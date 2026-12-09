import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository, isValidUsername } from "./users.js";

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-users-"));
    const db = SqliteStorage.openDatabase(directory);
    t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
    return { db, users: createUserRepository(db) };
}

test("用户名唯一且大小写不敏感，重复创建返回 null", async (t) => {
    const { users } = await fixture(t);
    const created = users.create({ username: "Alice", passwordHash: "scrypt$a$b" });
    assert.ok(created);
    assert.equal(created.role, "user");
    assert.equal(created.tokenVersion, 1);
    assert.equal(created.balance, 0);
    assert.match(created.id, /^u_[0-9a-f]{24}$/);
    assert.equal(users.create({ username: "alice", passwordHash: "scrypt$c$d" }), null);
    assert.equal(users.count(), 1);
    assert.equal(users.findByUsername("ALICE")?.id, created.id);
    assert.equal(users.findById(created.id)?.username, "Alice");
});

test("用户名规则：3–32 位字母、数字、下划线、连字符", async (t) => {
    const { users } = await fixture(t);
    for (const name of ["ab", "a".repeat(33), "有中文", "with space", "a@b"]) assert.equal(isValidUsername(name), false);
    assert.equal(users.create({ username: "ab", passwordHash: "x" }), null);
    for (const name of ["abc", "a_b-c", "A1".repeat(16)]) {
        assert.equal(isValidUsername(name), true);
        assert.ok(users.create({ username: name, passwordHash: "x" }));
    }
});

test("改密码推进 tokenVersion，管理员可以禁用与调整配额", async (t) => {
    const { users } = await fixture(t);
    const user = users.create({ username: "bob", passwordHash: "old", role: "admin" })!;
    users.setPassword(user.id, "new");
    const updated = users.findById(user.id)!;
    assert.deepEqual([updated.passwordHash, updated.tokenVersion], ["new", 2]);

    users.setDisabled(user.id, true);
    assert.equal(users.findById(user.id)?.disabled, true);
    users.setDisabled(user.id, false);
    assert.equal(users.findById(user.id)?.disabled, false);

    assert.equal(users.findById(user.id)?.quotaBytes, null);
    users.setQuota(user.id, 2 * 1024 * 1024 * 1024);
    assert.equal(users.findById(user.id)?.quotaBytes, 2 * 1024 * 1024 * 1024);
    users.setQuota(user.id, null);
    assert.equal(users.findById(user.id)?.quotaBytes, null);
});

test("列表按创建顺序返回，删除后不再出现在列表里", async (t) => {
    const { users } = await fixture(t);
    const first = users.create({ username: "first", passwordHash: "x" })!;
    const second = users.create({ username: "second", passwordHash: "x" })!;
    assert.deepEqual(users.list().map((user) => user.username), ["first", "second"]);
    users.remove(first.id);
    assert.deepEqual(users.list().map((user) => user.id), [second.id]);
    assert.equal(users.findById(first.id), null);
    // 删掉后同名可以重新注册
    assert.ok(users.create({ username: "first", passwordHash: "x" }));
});
