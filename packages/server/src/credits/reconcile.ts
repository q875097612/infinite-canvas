import type { DatabaseSync } from "node:sqlite";

export type CreditDrift = { userId: string; balance: number; ledger: number };

/**
 * 余额是缓存，流水是真相。正常路径下每次扣费都同时写 users.balance 和 credit_ledger，
 * 两者应该恒等；手动改库、进程在事务中途被杀等异常会让它漂移。
 * 这里以流水为准修正余额，并把修正明细返回给调用方告警。
 */
export function reconcileBalances(db: DatabaseSync): CreditDrift[] {
    const rows = db.prepare(`
        select u.id as id, u.balance as balance,
               coalesce((select sum(l.delta) from credit_ledger l where l.user_id = u.id), 0) as ledger
        from users u
    `).all() as { id: string; balance: number; ledger: number }[];
    const drifted = rows.filter((row) => row.balance !== row.ledger);
    if (!drifted.length) return [];
    const fix = db.prepare("update users set balance = ? where id = ?");
    db.exec("begin immediate");
    try {
        for (const row of drifted) fix.run(row.ledger, row.id);
        db.exec("commit");
    } catch (error) {
        db.exec("rollback");
        throw error;
    }
    return drifted.map((row) => ({ userId: row.id, balance: row.balance, ledger: row.ledger }));
}
