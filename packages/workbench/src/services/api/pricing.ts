/** 积分单价：管理员配置，按模型名全局生效（服务端写 model_pricing 的 `*` 通配行）。 */

export type PricingItem = { model: string; credits: number };

export async function fetchPricing(): Promise<PricingItem[]> {
    try {
        const response = await fetch("/api/admin/pricing", { credentials: "same-origin", headers: { accept: "application/json" } });
        if (!response.ok) return [];
        const data = (await response.json()) as { items?: PricingItem[] };
        return Array.isArray(data.items) ? data.items.filter((item) => typeof item?.model === "string" && typeof item?.credits === "number") : [];
    } catch {
        return [];
    }
}

/** 0 表示免费；服务端会照常保存一条 credits=0 的定价。 */
export async function savePricing(model: string, credits: number): Promise<void> {
    const response = await fetch("/api/admin/pricing", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, credits }),
    });
    if (response.ok) return;
    const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(data?.error?.message ?? "积分单价没有保存成功。");
}

/** 清除定价：模型回到「未定价」，选择它的用户会被拒绝。 */
export async function clearPricing(model: string): Promise<void> {
    const response = await fetch(`/api/admin/pricing?model=${encodeURIComponent(model)}`, { method: "DELETE", credentials: "same-origin" });
    if (response.ok) return;
    const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(data?.error?.message ?? "定价没有清除成功。");
}
