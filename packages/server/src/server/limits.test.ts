import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import type { Server } from "node:http";

import { createCanvasHttpApp } from "./http.js";
import { CanvasSession } from "../canvas/session.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository } from "./users.js";
import { hashPasswordAsync } from "./auth.js";
import { createCreditService } from "../credits/credits.js";
import type { ModelTasks } from "../models/tasks.js";
import type { PluginManager } from "../plugins/manager.js";

async function fixture(t: TestContext, limit: number) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-limits-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const user = users.create({ username: "agentuser", passwordHash: await hashPasswordAsync("password123"), mustChangePassword: false })!;
    const storage = SqliteStorage.open({ db, dataDirectory: directory, ownerId: user.id });
    const previous = process.env.AGENT_DAILY_LIMIT;
    process.env.AGENT_DAILY_LIMIT = String(limit);

    const app = createCanvasHttpApp({ url: "" }, new CanvasSession(), {
        users,
        auth: { secret: "test-secret" },
        database: db,
        creditsFor: (id) => createCreditService(db, id),
        contextFor: async () => ({ storage, plugins: {} as PluginManager, tasks: {} as ModelTasks }),
        sessionFor: () => new CanvasSession(),
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "agentuser", password: "password123" }) });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const withCookie = (pathname: string, init?: RequestInit) => fetch(base + pathname, { ...init, headers: { "content-type": "application/json", cookie, ...(init?.headers ?? {}) } });
    const agent = () => withCookie("/api/models/agent", {
        method: "POST",
        body: JSON.stringify({ groupId: "missing", model: "m", protocol: "chat-completions", protocolHeaders: {}, stream: false, body: {} }),
    });

    t.after(async () => {
        if (previous === undefined) delete process.env.AGENT_DAILY_LIMIT;
        else process.env.AGENT_DAILY_LIMIT = previous;
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await storage.close();
        db.close();
        await rm(directory, { recursive: true, force: true });
    });
    return { agent, withCookie, db, user };
}

test("Agent 对话超过每日轮次上限后返回 429", async (t) => {
    const { agent } = await fixture(t, 2);
    assert.notEqual((await agent()).status, 429);
    assert.notEqual((await agent()).status, 429);
    const blocked = await agent();
    assert.equal(blocked.status, 429);
    assert.equal(((await blocked.json()) as { error: { code: string } }).error.code, "AGENT_DAILY_LIMIT");
});

test("Agent 轮次按天统计：昨天的记录不占用今天额度", async (t) => {
    const { agent, db, user } = await fixture(t, 1);
    const yesterday = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    db.prepare("insert into tasks (id, owner_id, kind, status, quantity, succeeded, credits, unit_credits, created_at, updated_at) values ('t_old', ?, 'text', 'completed', 1, 1, 0, 0, ?, ?)").run(user.id, yesterday, yesterday);
    assert.notEqual((await agent()).status, 429);
    assert.equal((await agent()).status, 429);
});

test("/api/credits 返回余额、占用、进行中任务与今日轮次", async (t) => {
    const { withCookie, db, user } = await fixture(t, 200);
    const credits = createCreditService(db, user.id);
    credits.grant(10, "signup_bonus");
    credits.billing().reserve("task_1", 3, "ch", "img");
    const now = new Date().toISOString();
    db.prepare("insert into tasks (id, owner_id, kind, status, quantity, succeeded, credits, unit_credits, created_at, updated_at) values ('t_text', ?, 'text', 'completed', 1, 1, 0, 0, ?, ?)").run(user.id, now, now);

    const response = await withCookie("/api/credits");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { credits: { balance: number; reserved: number; available: number; running: number }; agent: { used: number; limit: number } };
    assert.deepEqual(body.credits, { balance: 10, reserved: 3, available: 7, running: 1 });
    assert.deepEqual(body.agent, { used: 1, limit: 200 });
});

test("/api/credits/ledger 返回最近流水与磁盘用量", async (t) => {
    const { withCookie, db, user } = await fixture(t, 200);
    const credits = createCreditService(db, user.id);
    credits.grant(10, "signup_bonus");
    credits.grant(-2, "model_call", "t1", "task:t1");
    const now = new Date().toISOString();
    db.prepare("insert into usage (owner_id, bytes, updated_at) values (?, ?, ?) on conflict(owner_id) do update set bytes = excluded.bytes").run(user.id, 2048, now);

    const response = await withCookie("/api/credits/ledger?limit=10");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { items: { delta: number; reason: string; balanceAfter: number }[]; usage: { bytes: number; quotaBytes: number | null } };
    assert.equal(body.items.length, 2);
    assert.deepEqual(body.items.map((item) => [item.delta, item.reason]).sort((a, b) => a[0] - b[0]), [[-2, "model_call"], [10, "signup_bonus"]]);
    assert.deepEqual(body.usage, { bytes: 2048, quotaBytes: null });
});

test("/api/credits/ledger 只返回自己的流水", async (t) => {
    const { withCookie, db, user } = await fixture(t, 200);
    const other = createUserRepository(db).create({ username: "otheruser", passwordHash: "x" })!;
    createCreditService(db, other.id).grant(99, "admin_grant");
    createCreditService(db, user.id).grant(5, "signup_bonus");
    const body = (await (await withCookie("/api/credits/ledger")).json()) as { items: { delta: number }[] };
    assert.deepEqual(body.items.map((item) => item.delta), [5]);
});
