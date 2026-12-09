import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository } from "../server/users.js";
import { createCreditService } from "./credits.js";
import { reconcileBalances } from "./reconcile.js";

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-reconcile-"));
    const db = SqliteStorage.openDatabase(directory);
    const user = createUserRepository(db).create({ username: "tester", passwordHash: "x" })!;
    t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
    return { db, user, credits: createCreditService(db, user.id) };
}

test("对账：余额与流水一致时不做任何修改", async (t) => {
    const { db, credits } = await fixture(t);
    credits.grant(10, "signup_bonus");
    assert.deepEqual(reconcileBalances(db), []);
});

test("对账：余额被改动后以流水为准修正并返回明细", async (t) => {
    const { db, user, credits } = await fixture(t);
    credits.grant(10, "signup_bonus");
    credits.grant(-4, "model_call", "t1", "task:t1");
    db.prepare("update users set balance = 999 where id = ?").run(user.id);

    const drifted = reconcileBalances(db);
    assert.deepEqual(drifted, [{ userId: user.id, balance: 999, ledger: 6 }]);
    assert.equal(credits.balance(), 6);
    assert.deepEqual(reconcileBalances(db), []);
});
