import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

/**
 * 积分：按「预占 → 成功结算 → 失败释放」走，与上游"成功才计费"保持一致。
 *
 * - 预占只减可用额度，不动余额；任务结束才真正扣钱并写流水。
 * - 结算数量取实际产出（一次请求可能生成多张图），失败/取消记 0。
 * - 单价按 `model_pricing` 查：先精确匹配渠道 + 模型，再回落到 `*` 通配；都没配视为免费。
 */

type PricingRow = { credits: number; unit: string };

export type TaskBilling = {
    /** 单次调用的价格；未配置定价时返回 null（该模型不可用）。 */
    unitPrice(channelId: string, model: string): number | null;
    /** 预占一次调用；可用余额不足返回 false。 */
    reserve(taskId: string, unit: number, channelId: string, model: string): boolean;
    /** 结算：succeeded 是实际产出的数量。 */
    settle(taskId: string, succeeded: number): void;
    /** 任务失败或取消：撤销预占，不扣费。 */
    release(taskId: string): void;
    /** 当前进行中的任务数，用于用户级并发上限。 */
    running(): number;
};

export function createCreditService(db: DatabaseSync, userId: string) {
    const balanceOf = db.prepare("select balance from users where id = ?");
    // 运行中的任务把预估额度占住，避免并发提交时全部通过余额检查。
    const heldOf = db.prepare("select coalesce(sum(unit_credits), 0) as held from tasks where owner_id = ? and status = 'running'");
    const runningOf = db.prepare("select count(*) as n from tasks where owner_id = ? and status = 'running'");
    const priceOf = db.prepare("select credits, unit from model_pricing where channel_id = ? and model = ?");
    const insertTask = db.prepare(`
        insert into tasks (id, owner_id, kind, status, quantity, succeeded, credits, unit_credits, channel_id, model, created_at, updated_at)
        values (?, ?, 'model', 'running', 1, 0, 0, ?, ?, ?, ?, ?)
    `);
    const updateTask = db.prepare("update tasks set unit_credits = ?, channel_id = ?, model = ?, status = 'running', updated_at = ? where id = ? and owner_id = ?");
    const taskOf = db.prepare("select unit_credits from tasks where id = ? and owner_id = ?");
    const finishTask = db.prepare("update tasks set status = 'completed', succeeded = ?, credits = ?, updated_at = ? where id = ? and owner_id = ?");
    const failTask = db.prepare("update tasks set status = 'failed', unit_credits = 0, credits = 0, updated_at = ? where id = ? and owner_id = ?");
    const addBalance = db.prepare("update users set balance = balance + ? where id = ?");
    const ledgerOf = db.prepare("select 1 as hit from credit_ledger where idempotency_key = ?");
    const insertLedger = db.prepare(`
        insert into credit_ledger (id, user_id, delta, reason, ref_id, idempotency_key, balance_after, created_at)
        values (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    function balance(): number {
        return (balanceOf.get(userId) as { balance: number } | undefined)?.balance ?? 0;
    }

    function available(): number {
        return balance() - reserved();
    }

    function reserved(): number {
        return (heldOf.get(userId) as { held: number }).held;
    }

    function running(): number {
        return (runningOf.get(userId) as { n: number }).n;
    }

    function unitPrice(channelId: string, model: string): number | null {
        // 查找顺序：精确渠道 → 该渠道的默认价 → 全局通配；都没有就是未定价。
        const exact = priceOf.get(channelId, model) as PricingRow | undefined;
        if (exact) return exact.credits;
        const channelDefault = priceOf.get(channelId, "*") as PricingRow | undefined;
        if (channelDefault) return channelDefault.credits;
        const wildcard = priceOf.get("*", model) as PricingRow | undefined;
        return wildcard?.credits ?? null;
    }

    function transaction<T>(run: () => T): T {
        db.exec("begin immediate");
        try {
            const result = run();
            db.exec("commit");
            return result;
        } catch (error) {
            db.exec("rollback");
            throw error;
        }
    }

    function applyDelta(delta: number, reason: string, refId: string | null, idempotencyKey: string | null): number {
        if (idempotencyKey && ledgerOf.get(idempotencyKey)) return balance();
        addBalance.run(delta, userId);
        const after = (balanceOf.get(userId) as { balance: number }).balance;
        insertLedger.run(randomUUID(), userId, delta, reason, refId, idempotencyKey, after, new Date().toISOString());
        return after;
    }

    return {
        balance,
        reserved,
        running,
        available,
        unitPrice,

        /** 调整积分（注册奖励、管理员充值/扣回、订单回执都走这里；负数表示扣回）。 */
        grant(amount: number, reason: string, refId: string | null = null, idempotencyKey: string | null = null): number {
            if (amount === 0) return balance();
            return transaction(() => applyDelta(amount, reason, refId, idempotencyKey));
        },

        billing(): TaskBilling {
            return {
                unitPrice,
                reserve(taskId, unit, channelId, model) {
                    if (unit <= 0) return true;
                    return transaction(() => {
                        if (available() < unit) return false;
                        const now = new Date().toISOString();
                        const existing = taskOf.get(taskId, userId) as { unit_credits: number } | undefined;
                        if (existing) updateTask.run(unit, channelId, model, now, taskId, userId);
                        else insertTask.run(taskId, userId, unit, channelId, model, now, now);
                        return true;
                    });
                },
                settle(taskId, succeeded) {
                    transaction(() => {
                        const row = taskOf.get(taskId, userId) as { unit_credits: number } | undefined;
                        if (!row) return;
                        const count = Math.max(0, Math.min(succeeded, 999));
                        const cost = row.unit_credits * count;
                        finishTask.run(count, cost, new Date().toISOString(), taskId, userId);
                        // 一个任务只结算一次：幂等键用 taskId。
                        if (cost > 0) applyDelta(-cost, "model_call", taskId, `task:${taskId}`);
                    });
                },
                release(taskId) {
                    failTask.run(new Date().toISOString(), taskId, userId);
                },
                running,
            };
        },
    };
}

export type CreditService = ReturnType<typeof createCreditService>;
