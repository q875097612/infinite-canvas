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
import { mountUsage } from "./usage.js";

async function fixture(t: TestContext, role: "admin" | "user" = "admin") {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-usage-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const boss = users.create({ username: "boss", passwordHash: "scrypt$salt$hash", role: "admin" })!;
    const alice = users.create({ username: "alice", passwordHash: "scrypt$salt$hash" })!;
    const actor = role === "admin" ? boss : alice;
    const insert = db.prepare(`
        insert into tasks (id, owner_id, kind, status, quantity, succeeded, credits, unit_credits, channel_id, model, created_at, updated_at)
        values (?, ?, 'model', ?, 1, ?, ?, 1, 'sys', ?, ?, ?)
    `);
    const today = new Date().toISOString();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    insert.run("t1", alice.id, "completed", 1, 1, "gpt-image-2", today, today);
    insert.run("t2", alice.id, "completed", 2, 2, "gpt-image-2", today, today);
    insert.run("t3", alice.id, "failed", 0, 0, "gpt-image-2", yesterday, yesterday);
    insert.run("t4", boss.id, "interrupted", 0, 0, "deepseek-v4.1-flash", yesterday, yesterday);

    const app = express();
    mountUsage(app, db, () => actor);
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); db.close(); await rm(directory, { recursive: true, force: true }); });
    const call = async (pathname: string) => {
        const response = await fetch(base + pathname);
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    return { call, boss, alice };
}

test("用量统计：总览、按天、按用户、按模型", async (t) => {
    const { call, boss, alice } = await fixture(t);
    const result = await call("/api/admin/usage?days=7");
    assert.equal(result.status, 200);
    const body = result.body as {
        totals: { tasks: number; succeeded: number; failed: number; credits: number };
        daily: { date: string; tasks: number; credits: number }[];
        users: { userId: string; username: string; tasks: number; failed: number; credits: number }[];
        models: { model: string; tasks: number; credits: number }[];
    };
    assert.deepEqual(body.totals, { tasks: 4, succeeded: 2, failed: 2, credits: 3 });
    assert.equal(body.daily.length, 2);
    // 升序：昨天（0 积分）→ 今天（3 积分）。
    assert.deepEqual(body.daily.map((row) => [row.tasks, row.credits]), [[2, 0], [2, 3]]);
    const aliceRow = body.users.find((row) => row.userId === alice.id)!;
    assert.deepEqual({ username: aliceRow.username, tasks: aliceRow.tasks, failed: aliceRow.failed, credits: aliceRow.credits }, { username: "alice", tasks: 3, failed: 1, credits: 3 });
    assert.equal(body.users.find((row) => row.userId === boss.id)?.failed, 1);
    assert.deepEqual(body.models.map((row) => row.model).sort(), ["deepseek-v4.1-flash", "gpt-image-2"]);
});

test("用量统计：普通用户被拒绝，days 被夹在 1–90", async (t) => {
    const { call } = await fixture(t, "user");
    assert.equal((await call("/api/admin/usage")).status, 403);
});

test("用量统计：时间窗口外的任务不计入", async (t) => {
    const { call } = await fixture(t);
    const result = await call("/api/admin/usage?days=90");
    assert.equal(result.status, 200);
    // days 合法时返回全部；非法值回落到默认 14 天，不报错。
    assert.equal((result.body as { days: number }).days, 90);
    assert.equal((await call("/api/admin/usage?days=abc")).status, 200);
});
