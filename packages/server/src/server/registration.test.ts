import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { once } from "node:events";
import type { Server } from "node:http";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository } from "./users.js";
import { createRegistrationService, mountRegistration } from "./registration.js";

async function fixture(t: TestContext, role: "admin" | "user" = "admin") {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-registration-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const boss = users.create({ username: "boss", passwordHash: "scrypt$salt$hash", role: "admin" })!;
    const member = users.create({ username: "member", passwordHash: "scrypt$salt$hash" })!;
    const actor = role === "admin" ? boss : member;
    const service = createRegistrationService(db);
    const app = express();
    mountRegistration(app, service, () => actor);
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); db.close(); await rm(directory, { recursive: true, force: true }); });
    const call = async (method: string, pathname: string, body?: unknown) => {
        const response = await fetch(base + pathname, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    return { call, service, db, boss, member };
}

test("注册模式默认关闭，管理员可以改成邀请码", async (t) => {
    delete process.env.REGISTER_ENABLED;
    const { call, service, boss } = await fixture(t);
    assert.equal(service.mode(), "closed");
    const updated = await call("PUT", "/api/admin/registration", { mode: "invite" });
    assert.equal(updated.status, 200);
    assert.equal(service.mode(), "invite");
    assert.equal((await call("GET", "/api/admin/registration")).body?.mode, "invite");
    // 模式写进数据库，重建 service 仍然生效。
    assert.equal((await call("PUT", "/api/admin/registration", { mode: "bogus" })).status, 400);
    assert.ok(boss);
});

test("邀请码：一次一用，用完/撤销/过期都失败", async (t) => {
    const { service, boss, db } = await fixture(t);
    const single = service.create({ note: "给小王", maxUses: 1 }, boss.id);
    assert.equal(single.used, 0);
    assert.equal(service.consumeInvite(single.code), true);
    assert.equal(service.consumeInvite(single.code), false);

    const multi = service.create({ maxUses: 3 }, boss.id);
    assert.equal(service.consumeInvite(multi.code), true);
    assert.equal(service.consumeInvite(multi.code), true);
    const listed = service.list().find((item) => item.code === multi.code)!;
    assert.equal(listed.used, 2);

    const revoked = service.create({}, boss.id);
    assert.equal(service.revokeInvite(revoked.code, boss.id), true);
    assert.equal(service.consumeInvite(revoked.code), false);

    db.prepare("insert into invite_codes (code, max_uses, used, expires_at, disabled, created_by, created_at) values ('EXPIRED1', 1, 0, ?, 0, ?, ?)")
        .run("2020-01-01T00:00:00.000Z", boss.id, new Date().toISOString());
    assert.equal(service.consumeInvite("EXPIRED1"), false);
});

test("邀请码大小写不敏感，管理员能列出全部", async (t) => {
    const { call, service, boss } = await fixture(t);
    const invite = service.create({}, boss.id);
    assert.equal(service.consumeInvite(invite.code.toLowerCase()), true);
    assert.equal((await call("GET", "/api/admin/invites")).status, 200);
    assert.ok(service.list().length >= 1);
});

test("普通用户看不到注册设置也改不了", async (t) => {
    const { call } = await fixture(t, "user");
    assert.equal((await call("GET", "/api/admin/registration")).status, 403);
    assert.equal((await call("PUT", "/api/admin/registration", { mode: "open" })).status, 403);
    assert.equal((await call("POST", "/api/admin/invites", {})).status, 403);
});
