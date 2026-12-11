/** 管理员用量统计：按天 / 用户 / 模型聚合任务数与积分消耗。 */

export type UsageTotals = { tasks: number; succeeded: number; failed: number; credits: number };
export type UsageDay = UsageTotals & { date: string };
export type UsageUser = UsageTotals & { userId: string; username: string; lastAt: string };
export type UsageModel = UsageTotals & { model: string; kind: string };

export type UsageReport = {
    days: number;
    totals: UsageTotals;
    daily: UsageDay[];
    users: UsageUser[];
    models: UsageModel[];
};

export async function fetchUsage(days: number): Promise<UsageReport> {
    const response = await fetch(`/api/admin/usage?days=${days}`, { credentials: "same-origin", headers: { accept: "application/json" } });
    const data = (await response.json().catch(() => null)) as (Partial<UsageReport> & { ok?: boolean; error?: { message?: string } }) | null;
    if (!response.ok || data?.ok === false) throw new Error(data?.error?.message ?? "用量统计暂时无法读取。");
    return {
        days: data?.days ?? days,
        totals: data?.totals ?? { tasks: 0, succeeded: 0, failed: 0, credits: 0 },
        daily: Array.isArray(data?.daily) ? data.daily : [],
        users: Array.isArray(data?.users) ? data.users : [],
        models: Array.isArray(data?.models) ? data.models : [],
    };
}
