import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { SqliteStorage } from "./sqlite-storage.js";
import { createUserRepository } from "../server/users.js";

async function fixture(t: TestContext, quota: number | null) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-quota-"));
    const db = SqliteStorage.openDatabase(directory);
    const user = createUserRepository(db).create({ username: "tester", passwordHash: "x", quotaBytes: quota })!;
    const storage = SqliteStorage.open({ db, dataDirectory: directory, ownerId: user.id });
    const used = () => (db.prepare("select bytes from usage where owner_id = ?").get(user.id) as { bytes: number } | undefined)?.bytes ?? 0;
    const write = (key: string, bytes: number) => storage.saveAsset("images", key, Readable.from(Buffer.alloc(bytes)), "image/png", "test");
    t.after(async () => { await storage.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
    return { db, user, storage, used, write };
}

test("配额：超过上限的写入被拒绝，已用空间不变", async (t) => {
    const { used, write } = await fixture(t, 1000);
    await write("a", 600);
    assert.equal(used(), 600);
    await assert.rejects(write("b", 600), { code: "STORAGE_QUOTA_EXCEEDED" });
    assert.equal(used(), 600);
});

test("配额：替换同名文件只算增量", async (t) => {
    const { used, write } = await fixture(t, 1000);
    await write("a", 600);
    await write("a", 700);
    assert.equal(used(), 700);
    await assert.rejects(write("a", 1200), { code: "STORAGE_QUOTA_EXCEEDED" });
    assert.equal(used(), 700);
});

test("配额：删除后释放空间，可以继续写入", async (t) => {
    const { storage, used, write } = await fixture(t, 1000);
    await write("a", 900);
    await storage.removeAsset("images", "a", "test");
    assert.equal(used(), 0);
    await write("b", 900);
    assert.equal(used(), 900);
});

test("配额：没设上限时不限制", async (t) => {
    const { used, write } = await fixture(t, null);
    await write("a", 5_000_000);
    assert.equal(used(), 5_000_000);
});
