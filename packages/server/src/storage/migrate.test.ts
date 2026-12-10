import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { FsStorage } from "./fs-storage.js";
import { SqliteStorage } from "./sqlite-storage.js";
import { migrateFsToSqlite } from "./migrate.js";
import { hashPassword } from "../server/auth.js";
import { createUserRepository } from "../server/users.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082", "hex");

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-migrate-"));
    t.after(async () => { await rm(directory, { recursive: true, force: true }); });
    const passwordHash = hashPassword("admin12345");
    const source = await FsStorage.open(directory);
    await source.save("state", "saved", { theme: "dark", note: "中文内容" }, "test");
    await source.save("scripts", "call", { scripts: [], removedBuiltinIds: [] }, "test");
    await source.save("privateChannels", "channels", [{ id: "ch1", name: "演示", baseUrl: "https://example.com/v1", groups: [] }], "test");
    await source.save("plugin:demo", "config", { enabled: true }, "test");
    await source.saveAsset("images", "img-1", Readable.from(PNG), "image/png", "test");
    await source.close();
    await writeFile(path.join(directory, "auth.json"), JSON.stringify({ secret: "kept-secret", secure: false, passwordHash }, null, 2));
    return { directory, passwordHash };
}

test("迁移：旧 auth.json 变成管理员，数据挂到该账号真实 id 下", async (t) => {
    const { directory, passwordHash } = await fixture(t);
    const report = await migrateFsToSqlite({ dataDirectory: directory, ownerId: "default" });

    assert.equal(report.admin, "admin");
    const db = SqliteStorage.openDatabase(directory);
    try {
        const admin = createUserRepository(db).findByUsername("admin");
        assert.ok(admin);
        assert.equal(admin.id, report.ownerId);
        assert.equal(admin.role, "admin");
        // 密码哈希原样搬过去，老密码还能登录
        assert.equal(admin.passwordHash, passwordHash);

        const target = SqliteStorage.open({ db, dataDirectory: directory, ownerId: report.ownerId });
        assert.deepEqual((await target.read("state", "saved"))?.value, { theme: "dark", note: "中文内容" });
        assert.deepEqual((await target.read("plugin:demo", "config"))?.value, { enabled: true });
        assert.deepEqual(report.records, { state: 1, scripts: 1, privateChannels: 1, "plugin:demo": 1 });
        assert.equal(report.assets, 1);
        assert.deepEqual(report.channels, { system: true, user: false });
        // 旧渠道只留系统渠道一份；用户记录写空数组，避免前端又补一条默认渠道。
        assert.deepEqual((await target.read("privateChannels", "channels"))?.value, []);

        const asset = await target.openAsset("images", "img-1");
        assert.ok(asset);
        assert.equal(asset.mime, "image/png");
        try {
            assert.deepEqual(Buffer.from(await asset.handle.readFile({ signal: undefined as never })), PNG);
        } finally {
            await asset.handle.close();
        }
        target.close();
    } finally {
        db.close();
    }

    // auth.json 只留签名密钥，密码哈希进了数据库
    const legacy = JSON.parse(await readFile(path.join(directory, "auth.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual(legacy, { secret: "kept-secret", secure: false });
});

test("迁移是幂等的：目标已存在时拒绝覆盖，原目录保持可回退", async (t) => {
    const { directory } = await fixture(t);
    const first = await migrateFsToSqlite({ dataDirectory: directory, ownerId: "default" });
    await assert.rejects(migrateFsToSqlite({ dataDirectory: directory, ownerId: "default" }), /overwrite/);
    // 原文件系统数据仍在，换回 CANVAS_STORAGE=fs 就能继续用
    const source = await FsStorage.open(directory);
    try {
        assert.deepEqual((await source.read("state", "saved"))?.value, { theme: "dark", note: "中文内容" });
    } finally {
        await source.close();
    }
    // 显式 overwrite 才能再跑一次：沿用已有管理员，不会重复建号，也不会把数据挂到占位 owner 上
    const again = await migrateFsToSqlite({ dataDirectory: directory, ownerId: "default", overwrite: true });
    assert.equal(again.admin, "admin");
    assert.equal(again.ownerId, first.ownerId);
    const db = SqliteStorage.openDatabase(directory);
    try {
        assert.equal(createUserRepository(db).list().length, 1);
    } finally {
        db.close();
    }
});
