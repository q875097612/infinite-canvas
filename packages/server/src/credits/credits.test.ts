import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SqliteStorage } from "../storage/sqlite-storage.js";
import { createUserRepository } from "../server/users.js";
import { createCreditService } from "./credits.js";

async function fixture(t: TestContext) {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-credits-"));
    const db = SqliteStorage.openDatabase(directory);
    const user = createUserRepository(db).create({ username: "tester", passwordHash: "scrypt$salt$hash" })!;
    const credits = createCreditService(db, user.id);
    t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
    return { db, userId: user.id, credits, billing: credits.billing() };
}

function price(db: ReturnType<typeof SqliteStorage.openDatabase>, channelId: string, model: string, credits: number) {
    db.prepare("insert or replace into model_pricing (channel_id, model, credits, unit, updated_at) values (?, ?, ?, 'call', ?)").run(channelId, model, credits, new Date().toISOString());
}

test("赠分按幂等键只入账一次，重复回执不改余额", async (t) => {
    const { credits, userId } = await fixture(t);
    assert.equal(credits.grant(10, "signup_bonus", userId, `signup:${userId}`), 10);
    assert.equal(credits.grant(10, "signup_bonus", userId, `signup:${userId}`), 10);
    assert.equal(credits.balance(), 10);
    assert.equal(credits.grant(0, "signup_bonus"), 10);
});

test("单价先精确匹配渠道，再渠道默认价、全局通配，都没配就是未定价", async (t) => {
    const { db, credits } = await fixture(t);
    // null 表示未定价：调用方据此拒绝使用，而不是当成免费
    assert.equal(credits.unitPrice("ch1", "img"), null);
    price(db, "*", "img", 3);
    assert.equal(credits.unitPrice("ch1", "img"), 3);
    price(db, "ch2", "img", 5);
    assert.equal(credits.unitPrice("ch2", "img"), 5);
    assert.equal(credits.unitPrice("ch1", "img"), 3);
    price(db, "ch3", "*", 7);
    assert.equal(credits.unitPrice("ch3", "img"), 7);
    assert.equal(credits.unitPrice("ch3", "video"), 7);
    assert.equal(credits.unitPrice("ch1", "video"), null);
});

test("预占只压可用额度，余额不足直接拒绝且不落任务", async (t) => {
    const { db, credits, billing } = await fixture(t);
    credits.grant(10, "signup_bonus");
    assert.equal(billing.reserve("t1", 4, "ch1", "img"), true);
    assert.deepEqual([credits.balance(), credits.available()], [10, 6]);
    // 6 之外再要 7 就超了
    assert.equal(billing.reserve("t2", 7, "ch1", "img"), false);
    assert.equal(credits.available(), 6);
    const rows = db.prepare("select id, status, unit_credits from tasks order by id").all() as { id: string; status: string; unit_credits: number }[];
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ id: "t1", status: "running", unit_credits: 4 }]);
});

test("结算按实际产出数量扣费，重复结算不会再扣一次", async (t) => {
    const { db, credits, billing } = await fixture(t);
    credits.grant(10, "signup_bonus");
    price(db, "*", "img", 3);
    billing.reserve("t1", 3, "ch1", "img");
    billing.settle("t1", 2);
    assert.deepEqual([credits.balance(), credits.available()], [4, 4]);
    billing.settle("t1", 2);
    assert.equal(credits.balance(), 4);
    const ledger = db.prepare("select delta, reason, ref_id, balance_after from credit_ledger order by created_at").all() as { delta: number; reason: string; ref_id: string; balance_after: number }[];
    assert.deepEqual(ledger.map((row) => ({ ...row })), [
        { delta: 10, reason: "signup_bonus", ref_id: null, balance_after: 10 },
        { delta: -6, reason: "model_call", ref_id: "t1", balance_after: 4 },
    ]);
    const task = db.prepare("select status, succeeded, credits from tasks where id = 't1'").get() as { status: string; succeeded: number; credits: number };
    assert.deepEqual({ ...task }, { status: "completed", succeeded: 2, credits: 6 });
});

test("任务失败释放预占：不扣钱也不留流水", async (t) => {
    const { db, credits, billing } = await fixture(t);
    credits.grant(10, "signup_bonus");
    billing.reserve("t1", 8, "ch1", "img");
    assert.equal(credits.available(), 2);
    billing.release("t1");
    assert.deepEqual([credits.balance(), credits.available()], [10, 10]);
    assert.equal((db.prepare("select count(*) as n from credit_ledger").get() as { n: number }).n, 1);
    assert.equal((db.prepare("select status from tasks where id = 't1'").get() as { status: string }).status, "failed");
});

test("定价为 0 的模型不预占也不扣费", async (t) => {
    const { credits, billing } = await fixture(t);
    billing.reserve("t1", 0, "ch1", "free");
    billing.settle("t1", 3);
    assert.deepEqual([credits.balance(), credits.available()], [0, 0]);
});
