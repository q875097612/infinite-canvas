import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { once } from "node:events";
import type { Server } from "node:http";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository, type StoredUser } from "./users.js";
import { createCreditService } from "../credits/credits.js";
import { mountAdminUsers } from "./admin-users.js";
import { verifyPassword } from "./auth.js";

async function fixture(t: TestContext, actorRole: "admin" | "user" = "admin") {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-admin-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const admin = users.create({ username: "boss", passwordHash: "scrypt$salt$hash", role: "admin" })!;
    const member = users.create({ username: "member", passwordHash: "scrypt$salt$hash" })!;
    const actor = users.create({ username: "actor", passwordHash: "scrypt$salt$hash", role: actorRole })!;
    const creditsFor = (id: string) => createCreditService(db, id);
    const app = express();
    mountAdminUsers(app, { users, creditsFor, actorOf: () => actor, database: db });
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); db.close(); await rm(directory, { recursive: true, force: true }); });
    const call = async (method: string, pathname: string, body?: unknown) => {
        const response = await fetch(base + pathname, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    return { call, users, creditsFor, admin, member, actor, db };
}

test("管理员可以列出用户与余额", async (t) => {
    const { call } = await fixture(t);
    const result = await call("GET", "/api/admin/users");
    assert.equal(result.status, 200);
    const names = (result.body as { items: { username: string }[] }).items.map((item) => item.username);
    assert.deepEqual(names, ["boss", "member", "actor"]);
});

test("充值按整数入账，负数可以扣减，非法金额拒绝", async (t) => {
    const { call, member, creditsFor } = await fixture(t);
    assert.equal((await call("POST", `/api/admin/users/${member.id}/grant`, { amount: 100 })).status, 200);
    assert.equal(creditsFor(member.id).balance(), 100);
    assert.equal((await call("POST", `/api/admin/users/${member.id}/grant`, { amount: -30 })).status, 200);
    assert.equal(creditsFor(member.id).balance(), 70);
    for (const amount of [0, 1.5, "10", 100001]) assert.equal((await call("POST", `/api/admin/users/${member.id}/grant`, { amount })).status, 400);
    assert.equal((await call("POST", `/api/admin/users/nope/grant`, { amount: 10 })).status, 404);
});

test("重置密码：新密码可校验，旧会话随 tokenVersion 失效", async (t) => {
    const { call, member, users } = await fixture(t);
    const before = users.findById(member.id)!.tokenVersion;
    assert.equal((await call("POST", `/api/admin/users/${member.id}/password`, { password: "short" })).status, 400);
    assert.equal((await call("POST", `/api/admin/users/${member.id}/password`, { password: "new-password-1" })).status, 200);
    const updated = users.findById(member.id)!;
    assert.equal(updated.tokenVersion, before + 1);
    assert.equal(verifyPassword("new-password-1", updated.passwordHash), true);
});

test("禁用与配额：不能禁用自己，其他人可以", async (t) => {
    const { call, actor, member, users } = await fixture(t);
    assert.equal((await call("PATCH", `/api/admin/users/${actor.id}`, { disabled: true })).status, 400);
    assert.equal(users.findById(actor.id)?.disabled, false);
    assert.equal((await call("PATCH", `/api/admin/users/${member.id}`, { disabled: true, quotaBytes: 2048 })).status, 200);
    assert.equal(users.findById(member.id)?.disabled, true);
    assert.equal(users.findById(member.id)?.quotaBytes, 2048);
    assert.equal((await call("PATCH", `/api/admin/users/${member.id}`, { quotaBytes: null })).status, 200);
    assert.equal(users.findById(member.id)?.quotaBytes, null);
});

test("普通用户访问管理接口一律 403", async (t) => {
    const { call } = await fixture(t, "user");
    assert.equal((await call("GET", "/api/admin/users")).status, 403);
    assert.equal((await call("POST", "/api/admin/users", { username: "newbie", password: "newbie-pass" })).status, 403);
});

test("列表返回每个用户的磁盘已用量", async (t) => {
    const { call, db, member } = await fixture(t);
    db.prepare("insert into usage (owner_id, bytes, updated_at) values (?, ?, ?)").run(member.id, 4096, new Date().toISOString());
    const result = await call("GET", "/api/admin/users");
    const items = (result.body as { items: { id: string; usedBytes: number }[] }).items;
    assert.equal(items.find((item) => item.id === member.id)?.usedBytes, 4096);
});
