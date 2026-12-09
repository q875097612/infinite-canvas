import { findGroupModel, type AiConfig } from "@workbench/stores/use-config-store";
import { useCreditsStore } from "@workbench/stores/use-credits-store";
import type { CreateMode } from "@workbench/services/create/logs";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

function modelValueOf(config: AiConfig, type: CreateMode) {
    if (type === "agent") return config.textModel;
    const key = type === "image" ? "imageModel" : type === "video" ? "videoModel" : "audioModel";
    return config[key] || config.model;
}

function quantityOf(config: AiConfig, type: CreateMode) {
    if (type === "image") return Math.max(1, Number(config.count) || 1);
    if (type === "video") return Math.max(1, Number(config.videoSeconds) || 1);
    return 1;
}

/**
 * 算出这次生成会不会扣积分、大概扣多少。
 * 只有系统渠道扣积分；用户自带 Key 的渠道免费，余额为 0 也不该拦住他。
 */
export function useCreditEstimate(config: AiConfig, type: CreateMode) {
    const credits = useCreditsStore((state) => state.credits);
    const pricing = useCreditsStore((state) => state.pricing);
    const found = findGroupModel(config, modelValueOf(config, type));
    const system = found?.channel.source === "system";
    const price = found?.model ? pricing[found.model.name] : undefined;
    const quantity = quantityOf(config, type);
    const estimate = system && price !== undefined ? price * quantity : null;
    const unpriced = Boolean(system && found?.model && price === undefined);
    const insufficient = Boolean(system && credits && (unpriced || (estimate !== null && estimate > credits.available)));
    return { credits, system, estimate, unpriced, insufficient, quantity };
}

export function CreateCreditHint({ config, type, className }: { config: AiConfig; type: CreateMode; className?: string }) {
    const { credits, system, estimate, unpriced, insufficient } = useCreditEstimate(config, type);
    const agent = useCreditsStore((state) => state.agent);

    if (type === "agent") {
        if (!agent || agent.limit <= 0) return null;
        const remaining = Math.max(0, agent.limit - agent.used);
        return <span className={cn("text-xs text-muted-foreground tabular-nums", className)}>
            {remaining > 0 ? `今日剩余 ${remaining} 轮对话` : "今日对话轮次已用完"}
        </span>;
    }
    if (!credits) return null;
    if (unpriced) return <span className={cn("text-xs text-destructive", className)}>该模型暂未开放</span>;
    if (system && estimate !== null) {
        return <span className={cn("text-xs tabular-nums", insufficient ? "text-destructive" : "text-muted-foreground", className)}>
            {insufficient ? "积分不足" : `本次约 ${estimate} 积分`}
            <span aria-hidden className="mx-1 opacity-40">·</span>
            可用 {credits.available}
        </span>;
    }
    // 用户自己的渠道不扣积分，不显示余额以免误导。
    return null;
}
