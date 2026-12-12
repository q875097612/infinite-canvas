import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { once } from "node:events";
import type { Server } from "node:http";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository, type StoredUser } from "./users.js";
import { hashPassword } from "./auth.js";
import { mountAccount } from "./account.js";

async function fixture(t: TestContext, role: "admin" | "user" = "user") {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-account-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const user = users.create({ username: "bob", passwordHash: hashPassword("bob123456"), role })!;
    const storageFor = (userId: string) => SqliteStorage.open({ db, dataDirectory: directory, ownerId: userId });
    const storage = storageFor(user.id);
    await storage.save("library", "a1", { name: "测试素材" }, "test");
    db.prepare("insert into credit_ledger (id, user_id, delta, reason, balance_after, created_at) values ('l1', ?, 10, 'signup_bonus', 10, ?)").run(user.id, new Date().toISOString());
    db.prepare("insert into usage (owner_id, bytes, updated_at) values (?, 1024, ?)").run(user.id, new Date().toISOString());

    const app = express();
    mountAccount(app, { db, dataDirectory: directory, users, storageFor, actorOf: () => user as StoredUser });
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); storage.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
    const call = async (method: string, pathname: string, body?: unknown) => {
        const response = await fetch(base + pathname, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, headers: response.headers, text: await response.text() };
    };
    return { call, db, users, user, directory };
}

test("导出：包含画布记录、积分流水与素材清单", async (t) => {
    const { call } = await fixture(t);
    const result = await call("GET", "/api/account/export");
    assert.equal(result.status, 200);
    assert.match(result.headers.get("content-disposition") ?? "", /attachment; filename="infinite-canvas-bob-/);
    const body = JSON.parse(result.text) as {
        user: { username: string };
        records: { library: { key: string; value: { name: string } }[] };
        credits: { reason: string }[];
        usage: { bytes: number };
        assets: Record<string, unknown[]>;
    };
    assert.equal(body.user.username, "bob");
    assert.equal(body.records.library.length, 1);
    assert.equal(body.records.library[0].value.name, "测试素材");
    assert.deepEqual(body.credits.map((item) => item.reason), ["signup_bonus"]);
    assert.equal(body.usage.bytes, 1024);
    assert.deepEqual(Object.keys(body.assets).sort(), ["images", "media", "previews"]);
});

test("注销：密码错误被拒，正确后清空账号与数据", async (t) => {
    const { call, db, user, directory } = await fixture(t);
    assert.equal((await call("POST", "/api/account/delete", { password: "wrong-password" })).status, 400);
    assert.ok(db.prepare("select 1 from users where id = ?").get(user.id));

    const result = await call("POST", "/api/account/delete", { password: "bob123456" });
    assert.equal(result.status, 200);
    assert.equal(db.prepare("select count(*) c from users where id = ?").get(user.id)?.c, 0);
    assert.equal(db.prepare("select count(*) c from records where owner_id = ?").get(user.id)?.c, 0);
    assert.equal(db.prepare("select count(*) c from credit_ledger where user_id = ?").get(user.id)?.c, 0);
    assert.equal(db.prepare("select count(*) c from usage where owner_id = ?").get(user.id)?.c, 0);
    assert.equal(existsSync(path.join(directory, "blobs", user.id)), false);
});

test("最后一个管理员不能注销", async (t) => {
    const { call } = await fixture(t, "admin");
    const result = await call("POST", "/api/account/delete", { password: "bob123456" });
    assert.equal(result.status, 400);
    assert.match(result.text, /LAST_ADMIN/);
});

test("注销会留下审计记录", async (t) => {
    const { call, db, user } = await fixture(t);
    await call("POST", "/api/account/delete", { password: "bob123456" });
    const row = db.prepare("select action, target_id as targetId from admin_audit where action = 'account.delete'").get() as { action: string; targetId: string } | undefined;
    assert.equal(row?.targetId, user.id);
});
