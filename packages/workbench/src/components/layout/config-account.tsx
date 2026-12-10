import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { fetchCredits, fetchLedger, type AgentQuota, type CreditsSnapshot, type LedgerItem, type UsageSnapshot } from "@workbench/services/api/credits";
import { useAuthStore } from "@workbench/stores/use-auth-store";

const GB = 1024 ** 3;

const REASON_LABELS: Record<string, string> = {
    signup_bonus: "注册赠送",
    admin_grant: "管理员调整",
    model_call: "生成扣费",
    order: "充值",
};

function bytesLabel(bytes: number) {
    if (bytes >= GB) return `${Number((bytes / GB).toFixed(2))} GB`;
    if (bytes >= 1024 ** 2) return `${Number((bytes / 1024 ** 2).toFixed(1))} MB`;
    return `${Math.round(bytes / 1024)} KB`;
}

function timeLabel(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** 账户页签：余额、今日对话、磁盘用量与最近积分流水。 */
export function ConfigAccount({ signal }: { signal: AbortSignal }) {
    const user = useAuthStore((state) => state.user);
    const [credits, setCredits] = useState<CreditsSnapshot | null>(null);
    const [agent, setAgent] = useState<AgentQuota | null>(null);
    const [ledger, setLedger] = useState<LedgerItem[]>([]);
    const [usage, setUsage] = useState<UsageSnapshot | null>(null);
    const [loaded, setLoaded] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);

    const load = async () => {
        setRefreshing(true);
        try {
            const [snapshot, entries] = await Promise.all([fetchCredits(), fetchLedger(50)]);
            if (signal.aborted) return;
            setCredits(snapshot.credits);
            setAgent(snapshot.agent);
            setLedger(entries.items);
            setUsage(entries.usage);
            setError(null);
        } catch (cause) {
            if (!signal.aborted) setError(cause instanceof Error ? cause.message : "账户信息暂时无法读取。");
        } finally {
            if (!signal.aborted) { setLoaded(true); setRefreshing(false); }
        }
    };

    useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
    if (!user) return null;

    const quota = usage?.quotaBytes ?? null;
    const ratio = usage && quota ? Math.min(1, usage.bytes / quota) : 0;

    return <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-sm font-semibold text-background">{user.username.slice(0, 1).toUpperCase()}</span>
                <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{user.username}</p>
                    <p className="text-xs text-(--channel-secondary)">{user.role === "admin" ? "管理员" : "成员"}</p>
                </div>
            </div>
            <Button type="button" variant="ghost" size="xs" disabled={refreshing} onClick={() => void load()}>
                <RefreshCw aria-hidden className={cn("size-3.5", refreshing && "animate-spin")} />
                刷新
            </Button>
        </div>

        {error ? <p className="rounded-lg border border-(--channel-line) py-8 text-center text-sm text-(--channel-secondary)">{error}</p>
            : !loaded ? <div className="flex items-center justify-center gap-2 py-10 text-sm text-(--channel-secondary)"><Loader2 aria-hidden className="size-4 animate-spin" />读取中…</div>
                : <div className="thin-scrollbar min-h-0 flex-1 space-y-4 overflow-auto overscroll-contain">
                    {credits ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <Stat label="可用积分" value={credits.available} highlight={credits.available <= 0} />
                        <Stat label="余额" value={credits.balance} />
                        <Stat label="进行中占用" value={credits.reserved} />
                        <Stat label="进行中任务" value={credits.running} />
                    </div> : <p className="rounded-lg border border-(--channel-line) px-3 py-2.5 text-sm text-(--channel-secondary)">当前部署未启用积分。</p>}

                    {agent && agent.limit > 0 ? <p className="text-xs text-(--channel-secondary)">今日对话 {agent.used} / {agent.limit} 轮</p> : null}

                    {usage ? <section className="rounded-lg border border-(--channel-line) p-3.5">
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                            <span>磁盘用量</span>
                            <span className="tabular-nums text-(--channel-secondary)">{bytesLabel(usage.bytes)}{quota ? ` / ${bytesLabel(quota)}` : " · 不限"}</span>
                        </div>
                        {quota ? <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/10">
                            <div className={cn("h-full rounded-full", ratio >= 0.9 ? "bg-destructive" : "bg-foreground/60")} style={{ width: `${Math.max(ratio * 100, usage.bytes > 0 ? 2 : 0)}%` }} />
                        </div> : null}
                    </section> : null}

                    <section>
                        <h3 className="mb-2 text-sm font-medium">积分明细</h3>
                        {ledger.length ? <ul className="divide-y divide-(--channel-line) rounded-lg border border-(--channel-line)">
                            {ledger.map((item) => <li key={item.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                                <span className="w-28 shrink-0 text-xs text-(--channel-secondary)">{timeLabel(item.createdAt)}</span>
                                <span className="min-w-0 flex-1 truncate">{REASON_LABELS[item.reason] ?? item.reason}</span>
                                <span className={cn("shrink-0 font-medium tabular-nums", item.delta > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-foreground")}>{item.delta > 0 ? `+${item.delta}` : item.delta}</span>
                                <span className="w-16 shrink-0 text-right text-xs tabular-nums text-(--channel-secondary)">{item.balanceAfter}</span>
                            </li>)}
                        </ul> : <p className="rounded-lg border border-dashed border-(--channel-line) py-8 text-center text-sm text-(--channel-secondary)">暂无记录</p>}
                    </section>
                </div>}
    </div>;
}

function Stat({ label, value, highlight }: { label: string; value: number; highlight?: boolean }) {
    return <div className="rounded-lg border border-(--channel-line) px-3 py-2.5">
        <p className="text-xs text-(--channel-secondary)">{label}</p>
        <p className={cn("mt-0.5 text-lg font-semibold tabular-nums", highlight && "text-destructive")}>{value}</p>
    </div>;
}
