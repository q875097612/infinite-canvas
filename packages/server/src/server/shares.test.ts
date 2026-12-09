import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository, type StoredUser } from "./users.js";
import { mountShares } from "./shares.js";

const projectDocument = {
    schemaVersion: 1, id: "p_1", title: "海报", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
    nodes: [{
        id: "n_1", type: "image", title: "主图", position: { x: 0, y: 0 }, width: 100, height: 100,
        metadata: {
            prompt: "内部提示词",
            images: [
                { id: "i_1", status: "success", storageKey: "image:aaa", naturalWidth: 512, naturalHeight: 512, bytes: 8, mimeType: "image/png", content: "" },
                { id: "i_2", status: "success", storageKey: "image:bbb", naturalWidth: 512, naturalHeight: 512, bytes: 8, mimeType: "image/png", content: "" },
            ],
        },
    }],
    connections: [],
};

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-share-http-"));
    const db = SqliteStorage.openDatabase(directory);
    const user = createUserRepository(db).create({ username: "sharer", passwordHash: "x" })!;
    const storage = SqliteStorage.open({ db, dataDirectory: directory, ownerId: user.id });
    await storage.save("projects", "p_1", projectDocument, "test");
    // 一张被画布引用的图，一张没被引用的图——后者不能被分享链接取到。
    await storage.saveAsset("images", "image:aaa", Readable.from(Buffer.from("AAA")), "image/png", "test");
    await storage.saveAsset("images", "image:bbb", Readable.from(Buffer.from("BBB")), "image/png", "test");
    await storage.saveAsset("images", "image:zzz", Readable.from(Buffer.from("ZZZ")), "image/png", "test");

    let current: StoredUser | undefined = user;
    const app = express();
    mountShares(app, { db, storageOf: () => storage, actorOf: () => current, secret: "test-secret" });
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const call = async (method: string, pathname: string, body?: unknown, headers: Record<string, string> = {}) => {
        const response = await fetch(base + pathname, {
            method,
            headers: { "content-type": "application/json", ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
    };
    const signOut = () => { current = undefined; };
    const signIn = () => { current = user; };

    t.after(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await storage.close();
        db.close();
        await rm(directory, { recursive: true, force: true });
    });
    return { call, signOut, signIn, db, user, base };
}

test("未登录不能创建分享", async (t) => {
    const { call, signOut } = await fixture(t);
    signOut();
    assert.equal((await call("POST", "/api/shares", { targetId: "p_1" })).status, 401);
});

test("创建分享返回 22 位 token，重复创建复用同一个链接", async (t) => {
    const { call } = await fixture(t);
    const first = await call("POST", "/api/shares", { targetId: "p_1" });
    assert.equal(first.status, 200);
    const token = (first.body as { share: { token: string; title: string; hasPasscode: boolean } }).share;
    assert.equal(token.token.length, 22);
    assert.equal(token.title, "海报");
    assert.equal(token.hasPasscode, false);

    const second = await call("POST", "/api/shares", { targetId: "p_1", passcode: "1234" });
    const again = (second.body as { share: { token: string; hasPasscode: boolean } }).share;
    assert.equal(again.token, token.token);
    assert.equal(again.hasPasscode, true);
});

test("无效验证码格式被拒绝", async (t) => {
    const { call } = await fixture(t);
    assert.equal((await call("POST", "/api/shares", { targetId: "p_1", passcode: "ab12" })).status, 400);
    assert.equal((await call("POST", "/api/shares", { targetId: "p_1", passcode: "1234567" })).status, 400);
});

test("分享不存在的画布返回 404", async (t) => {
    const { call } = await fixture(t);
    assert.equal((await call("POST", "/api/shares", { targetId: "p_missing" })).status, 404);
});

test("无验证码的公开分享：匿名可读元信息与内容，且不含内部字段", async (t) => {
    const { call, signOut } = await fixture(t);
    const token = (await call("POST", "/api/shares", { targetId: "p_1" })).body.share.token as string;
    signOut();

    const meta = await call("GET", `/api/public/shares/${token}`);
    assert.equal(meta.status, 200);
    assert.equal(meta.body.share.title, "海报");
    assert.equal(meta.body.share.unlocked, true);

    const content = await call("GET", `/api/public/shares/${token}/content`);
    assert.equal(content.status, 200);
    assert.equal(content.body.project.nodes.length, 1);
    const raw = JSON.stringify(content.body);
    assert.equal(raw.includes("内部提示词"), false);
    assert.equal(raw.includes("image:zzz"), false);
});

test("带验证码的分享：未解锁 403，错误 401，正确后 cookie 放行", async (t) => {
    const { call, signOut } = await fixture(t);
    const token = (await call("POST", "/api/shares", { targetId: "p_1", passcode: "4321" })).body.share.token as string;
    signOut();

    assert.equal((await call("GET", `/api/public/shares/${token}/content`)).status, 403);
    const meta = await call("GET", `/api/public/shares/${token}`);
    assert.equal(meta.body.share.hasPasscode, true);
    assert.equal(meta.body.share.unlocked, false);

    assert.equal((await call("POST", `/api/public/shares/${token}/unlock`, { passcode: "0000" })).status, 401);
    const unlocked = await call("POST", `/api/public/shares/${token}/unlock`, { passcode: "4321" });
    assert.equal(unlocked.status, 200);
    const cookie = unlocked.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.match(cookie, /^ic_share_/);

    const content = await call("GET", `/api/public/shares/${token}/content`, undefined, { cookie });
    assert.equal(content.status, 200);
});

test("资产代理：只放行快照引用过的素材", async (t) => {
    const { call, signOut, base } = await fixture(t);
    const token = (await call("POST", "/api/shares", { targetId: "p_1" })).body.share.token as string;
    signOut();

    const asset = async (collection: string, key: string) => fetch(`${base}/api/public/shares/${token}/assets/${collection}/${encodeURIComponent(key)}`);
    const ok = await asset("images", "image:aaa");
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "AAA");
    assert.equal((await asset("images", "image:zzz")).status, 404);
    assert.equal((await asset("other", "image:aaa")).status, 404);
});

test("撤销后链接失效", async (t) => {
    const { call, signOut, signIn } = await fixture(t);
    const token = (await call("POST", "/api/shares", { targetId: "p_1" })).body.share.token as string;
    signOut();
    assert.equal((await call("GET", `/api/public/shares/${token}`)).status, 200);
    signIn();
    assert.equal((await call("DELETE", `/api/shares/${token}`)).status, 200);
    signOut();
    assert.equal((await call("GET", `/api/public/shares/${token}`)).status, 404);
});

test("过期后链接失效", async (t) => {
    const { call, signOut, db } = await fixture(t);
    const token = (await call("POST", "/api/shares", { targetId: "p_1", expiry: "1d" })).body.share.token as string;
    db.prepare("update shares set expires_at = ? where token = ?").run(new Date(Date.now() - 1000).toISOString(), token);
    signOut();
    assert.equal((await call("GET", `/api/public/shares/${token}`)).status, 404);
});

test("登录用户能查到自己项目的分享状态", async (t) => {
    const { call } = await fixture(t);
    assert.equal((await call("GET", "/api/shares?targetId=p_1")).body.share, null);
    const token = (await call("POST", "/api/shares", { targetId: "p_1" })).body.share.token as string;
    const found = await call("GET", "/api/shares?targetId=p_1");
    assert.equal(found.body.share.token, token);
    assert.equal(found.body.share.title, "海报");
    assert.equal(found.body.share.views, 0);
});
