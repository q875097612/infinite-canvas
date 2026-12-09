import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { FsStorage } from "../storage/fs-storage.js";
import { findChannelGroup } from "./channels.js";

const channel = (id: string, groupId: string): ModelChannel => ({ id, name: id, baseUrl: "https://example.com/v1", groups: [{ id: groupId, name: groupId, apiKey: "k", models: [] }] });

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-channels-"));
    const storage = await FsStorage.open(directory);
    await storage.save("privateChannels", "channels", [channel("ch_user", "g_user")], "test");
    t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }); });
    return storage;
}

test("渠道归属：命中用户自己的渠道，返回 user", async (t) => {
    const storage = await fixture(t);
    const found = await findChannelGroup(storage, "g_user", [channel("ch_sys", "g_sys")]);
    assert.deepEqual({ channel: found.channel.id, source: found.source }, { channel: "ch_user", source: "user" });
});

test("用户渠道没命中时回落到系统渠道，返回 system", async (t) => {
    const storage = await fixture(t);
    const found = await findChannelGroup(storage, "g_sys", [channel("ch_sys", "g_sys")]);
    assert.deepEqual({ channel: found.channel.id, source: found.source }, { channel: "ch_sys", source: "system" });
});

test("同名分组时用户渠道优先，不会被系统渠道顶掉", async (t) => {
    const storage = await fixture(t);
    const found = await findChannelGroup(storage, "g_user", [channel("ch_sys", "g_user")]);
    assert.equal(found.source, "user");
    assert.equal(found.channel.id, "ch_user");
});

test("两边都找不到时按配置缺失处理", async (t) => {
    const storage = await fixture(t);
    await assert.rejects(findChannelGroup(storage, "g_missing", [channel("ch_sys", "g_sys")]), /MODEL_CONFIG_MISSING/);
});
