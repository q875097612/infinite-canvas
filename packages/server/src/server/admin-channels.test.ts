import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { once } from "node:events";
import type { Server } from "node:http";

import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { mountAdminChannels } from "./admin-channels.js";
import { loadSystemChannels, saveSystemChannels } from "../models/system-channels.js";
import type { StoredUser } from "./users.js";

const channel = (id: string, apiKey = "sk-demo"): ModelChannel => ({ id, name: id, baseUrl: "https://example.com/v1", groups: [{ id: `${id}_g`, name: "默认", apiKey, models: [{ name: "gpt-image-1", capability: "image" }] }] });

async function fixture(t: TestContext, role: "admin" | "user" = "admin") {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-admin-channels-"));
    const state = { current: [channel("ch_sys")] };
    const app = express();
    mountAdminChannels(app, {
        current: () => state.current,
        save: async (channels) => { state.current = channels; await saveSystemChannels(directory, channels); },
        actorOf: () => ({ id: "u_1", username: "actor", role } as StoredUser),
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
    const call = async (method: string, pathname: string, body?: unknown) => {
        const response = await fetch(base + pathname, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    return { call, directory, state };
}

test("管理员可以读取带密钥的系统渠道", async (t) => {
    const { call } = await fixture(t);
    const result = await call("GET", "/api/admin/system-channels");
    assert.equal(result.status, 200);
    const channels = (result.body as { channels: ModelChannel[] }).channels;
    assert.equal(channels[0].groups[0].apiKey, "sk-demo");
});

test("保存会写文件、原地更新并剥掉 source 标记", async (t) => {
    const { call, directory, state } = await fixture(t);
    const next = [{ ...channel("ch_new", "sk-new"), source: "system" as const }];
    assert.equal((await call("PUT", "/api/admin/system-channels", { channels: next })).status, 200);
    assert.deepEqual(state.current.map((item) => item.id), ["ch_new"]);
    assert.equal((state.current[0] as { source?: string }).source, undefined);
    const onDisk = await loadSystemChannels(directory);
    assert.equal(onDisk[0].groups[0].apiKey, "sk-new");
    assert.match(await readFile(path.join(directory, "shared", "channels.json"), "utf8"), /ch_new/);
});

test("格式不合法时拒绝且不落盘", async (t) => {
    const { call, directory } = await fixture(t);
    assert.equal((await call("PUT", "/api/admin/system-channels", { channels: [{ id: 1 }] })).status, 400);
    assert.deepEqual(await loadSystemChannels(directory), []);
});

test("普通用户不能读也不能写", async (t) => {
    const { call } = await fixture(t, "user");
    assert.equal((await call("GET", "/api/admin/system-channels")).status, 403);
    assert.equal((await call("PUT", "/api/admin/system-channels", { channels: [] })).status, 403);
});
