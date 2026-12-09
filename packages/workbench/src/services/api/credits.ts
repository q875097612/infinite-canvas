/** 积分与 Agent 配额查询：生成按钮旁的提示与禁用判断都用这一份数据。 */

export type CreditsSnapshot = { balance: number; reserved: number; available: number; running: number };
export type AgentQuota = { used: number; limit: number };

export async function fetchCredits(): Promise<{ credits: CreditsSnapshot | null; agent: AgentQuota | null }> {
    const response = await fetch("/api/credits", { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!response.ok) return { credits: null, agent: null };
    const data = (await response.json().catch(() => null)) as { credits?: CreditsSnapshot | null; agent?: AgentQuota | null } | null;
    return { credits: data?.credits ?? null, agent: data?.agent ?? null };
}

/** 模型单价（按模型名）；未配置的模型不在结果里。 */
export async function fetchPricing(): Promise<Record<string, number>> {
    const response = await fetch("/api/pricing", { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!response.ok) return {};
    const data = (await response.json().catch(() => null)) as { items?: { model: string; credits: number }[] } | null;
    const result: Record<string, number> = {};
    for (const item of data?.items ?? []) {
        if (typeof item?.model === "string" && Number.isFinite(item.credits)) result[item.model] = item.credits;
    }
    return result;
}
