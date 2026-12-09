import { create } from "zustand";

import { fetchCredits, fetchPricing, type AgentQuota, type CreditsSnapshot } from "@workbench/services/api/credits";

type CreditsState = {
    credits: CreditsSnapshot | null;
    agent: AgentQuota | null;
    /** 模型名 → 积分单价；未定价的模型不在表里。 */
    pricing: Record<string, number>;
    loaded: boolean;
    refresh: () => Promise<void>;
};

/** 余额、进行中占用与今日对话次数：登录后在生成入口处读取，生成完成后再刷新一次。 */
export const useCreditsStore = create<CreditsState>((set) => ({
    credits: null,
    agent: null,
    pricing: {},
    loaded: false,
    refresh: async () => {
        const [snapshot, pricing] = await Promise.all([
            fetchCredits().catch(() => ({ credits: null, agent: null })),
            fetchPricing().catch(() => ({})),
        ]);
        set({ credits: snapshot.credits, agent: snapshot.agent, pricing, loaded: true });
    },
}));
