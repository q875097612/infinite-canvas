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
import { createCreditService } from "../credits/credits.js";
import { mountPricing } from "./pricing.js";

async function fixture(t: TestContext, role: "admin" | "user" = "admin") {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-pricing-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const boss = users.create({ username: "boss", passwordHash: "scrypt$salt$hash", role: "admin" })!;
    const member = users.create({ username: "member", passwordHash: "scrypt$salt$hash" })!;
    const actor = role === "admin" ? boss : member;
    const app = express();
    mountPricing(app, db, () => actor);
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); db.close(); await rm(directory, { recursive: true, force: true }); });
    const call = async (method: string, pathname: string, body?: unknown) => {
        const response = await fetch(base + pathname, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    return { call, db, member };
}

const priceOf = (db: ReturnType<typeof SqliteStorage.openDatabase>, userId: string, model: string) => createCreditService(db, userId).unitPrice("*", model);

test("0 积分表示免费可用，不再等于删除定价", async (t) => {
    const { call, db, member } = await fixture(t);
    assert.equal(priceOf(db, member.id, "gpt-image-2"), null);
    assert.equal((await call("PUT", "/api/admin/pricing", { model: "gpt-image-2", credits: 0 })).status, 200);
    assert.equal(priceOf(db, member.id, "gpt-image-2"), 0);
    const list = (await call("GET", "/api/admin/pricing")).body as { items: { model: string; credits: number }[] };
    assert.deepEqual(list.items, [{ model: "gpt-image-2", credits: 0 }]);
});

test("DELETE 清除定价后模型回到未定价", async (t) => {
    const { call, db, member } = await fixture(t);
    await call("PUT", "/api/admin/pricing", { model: "gpt-image-2", credits: 4 });
    assert.equal(priceOf(db, member.id, "gpt-image-2"), 4);
    assert.equal((await call("DELETE", "/api/admin/pricing?model=gpt-image-2")).status, 200);
    assert.equal(priceOf(db, member.id, "gpt-image-2"), null);
});

test("非管理员不能改定价", async (t) => {
    const { call } = await fixture(t, "user");
    assert.equal((await call("PUT", "/api/admin/pricing", { model: "gpt-image-2", credits: 1 })).status, 403);
    assert.equal((await call("DELETE", "/api/admin/pricing?model=gpt-image-2")).status, 403);
});
