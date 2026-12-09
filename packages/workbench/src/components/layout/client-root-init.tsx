import { useEffect, type ReactNode } from "react";
import { ensurePluginsLoaded } from "@workbench/lib/plugins/manager";
import { useCreditsStore } from "@workbench/stores/use-credits-store";

import { usePromptSourceScheduler } from "@workbench/hooks/use-prompt-source-scheduler";

export function ClientRootInit({ children }: { children: ReactNode }) {
    usePromptSourceScheduler();
    useEffect(() => { void ensurePluginsLoaded().catch((error) => console.error("[plugins] startup failed", error)); }, []);
    // 登录后先取一次积分与对话额度；本地免登录模式接口返回 401，store 保持空。
    useEffect(() => { void useCreditsStore.getState().refresh(); }, []);

    return <>{children}</>;
}
