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
import type { ModelTasks } from "../models/tasks.js";
import type { PluginManager } from "../plugins/manager.js";

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-password-"));
    const db = SqliteStorage.openDatabase(directory);
    const users = createUserRepository(db);
    const user = users.create({ username: "tester", passwordHash: await hashPasswordAsync("password123"), mustChangePassword: false })!;
    const storage = SqliteStorage.open({ db, dataDirectory: directory, ownerId: user.id });
    const app = createCanvasHttpApp({ url: "" }, new CanvasSession(), {
        users,
        auth: { secret: "test-secret" },
        database: db,
        contextFor: async () => ({ storage, plugins: {} as PluginManager, tasks: {} as ModelTasks }),
        sessionFor: () => new CanvasSession(),
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const login = async (password: string) => {
        const response = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "tester", password }) });
        return { status: response.status, body: (await response.json()) as { user: { mustChangePassword: boolean } }, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
    };
    const me = (cookie: string) => fetch(`${base}/api/auth/me`, { headers: { cookie } });
    const changePassword = (cookie: string, body: unknown) => fetch(`${base}/api/auth/password`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });

    t.after(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await storage.close();
        db.close();
        await rm(directory, { recursive: true, force: true });
    });
    return { login, me, changePassword, users, user, db };
}

test("改密码：校验旧密码、长度与重复，成功后旧会话失效", async (t) => {
    const { login, me, changePassword } = await fixture(t);
    const session = await login("password123");
    assert.equal((await changePassword(session.cookie, { currentPassword: "wrongpass", newPassword: "newpassword123" })).status, 400);
    assert.equal((await changePassword(session.cookie, { currentPassword: "password123", newPassword: "short" })).status, 400);
    assert.equal((await changePassword(session.cookie, { currentPassword: "password123", newPassword: "password123" })).status, 400);

    const changed = await changePassword(session.cookie, { currentPassword: "password123", newPassword: "newpassword123" });
    assert.equal(changed.status, 200);
    const body = (await changed.json()) as { user: { mustChangePassword: boolean } };
    assert.equal(body.user.mustChangePassword, false);
    // 改密推进 tokenVersion：旧 cookie 作废，响应里换发的新 cookie 仍然可用。
    assert.equal((await me(session.cookie)).status, 401);
    const fresh = changed.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.equal((await me(fresh)).status, 200);
    assert.equal((await login("password123")).status, 401);
    assert.equal((await login("newpassword123")).status, 200);
});

test("管理员重置密码后首次登录带 mustChangePassword 标记", async (t) => {
    const { login, changePassword, users, user } = await fixture(t);
    users.setPassword(user.id, await hashPasswordAsync("temp-pass-123"));
    const session = await login("temp-pass-123");
    assert.equal(session.status, 200);
    assert.equal(session.body.user.mustChangePassword, true);

    const changed = await changePassword(session.cookie, { currentPassword: "temp-pass-123", newPassword: "my-own-pass-1" });
    assert.equal(changed.status, 200);
    assert.equal(((await changed.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword, false);
    assert.equal((await login("my-own-pass-1")).body.user.mustChangePassword, false);
});

test("注册用户自己设的密码不要求改密", async (t) => {
    const { db } = await fixture(t);
    const users = createUserRepository(db);
    assert.equal(users.create({ username: "selfset", passwordHash: "x", mustChangePassword: false })?.mustChangePassword, false);
    assert.equal(users.create({ username: "adminmade", passwordHash: "x" })?.mustChangePassword, true);
});
