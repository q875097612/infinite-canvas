import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { fetchUsage, type UsageReport } from "@workbench/services/api/usage";

const ranges = [7, 14, 30] as const;

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
    return <div className="rounded-lg border border-(--channel-line) px-3 py-2.5">
        <p className="m-0 text-xs text-(--channel-secondary)">{label}</p>
        <p className={cn("m-0 mt-1 text-xl font-semibold tabular-nums", tone === "warn" && value > 0 && "text-destructive")}>{value}</p>
    </div>;
}

/** 管理员用量统计：按天 / 用户 / 模型看生成次数与积分消耗。普通用户看不到这个页签。 */
export function ConfigUsage() {
    const [days, setDays] = useState<(typeof ranges)[number]>(14);
    const [report, setReport] = useState<UsageReport | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);

    const load = async (value: number) => {
        setRefreshing(true);
        try {
            setReport(await fetchUsage(value));
            setError(null);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "用量统计暂时无法读取。");
        } finally {
            setRefreshing(false);
        }
    };

    useEffect(() => { void load(days); }, [days]);

    const totals = report?.totals;
    return <div className="flex min-h-0 flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-(--channel-secondary)">{report ? `近 ${report.days} 天` : "读取中…"}</span>
            <div className="flex items-center gap-1">
                {ranges.map((value) => <Button key={value} type="button" size="xs" variant={days === value ? "outline" : "ghost"} onClick={() => setDays(value)}>{value} 天</Button>)}
                <Button type="button" variant="ghost" size="xs" disabled={refreshing} onClick={() => void load(days)}>
                    <RefreshCw aria-hidden className={cn("size-3.5", refreshing && "animate-spin")} />
                </Button>
            </div>
        </div>

        {error ? <p className="rounded-lg border border-(--channel-line) py-8 text-center text-sm text-(--channel-secondary)">{error}</p>
            : !report || !totals ? <div className="flex items-center justify-center gap-2 py-10 text-sm text-(--channel-secondary)"><Loader2 aria-hidden className="size-4 animate-spin" />读取中…</div>
            : <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <Stat label="生成次数" value={totals.tasks} />
                    <Stat label="成功" value={totals.succeeded} />
                    <Stat label="失败" value={totals.failed} tone="warn" />
                    <Stat label="消耗积分" value={totals.credits} />
                </div>

                <section>
                    <h3 className="m-0 mb-2 text-sm font-semibold">按天</h3>
                    {report.daily.length ? <div className="thin-scrollbar max-h-56 overflow-auto overscroll-contain rounded-lg border border-(--channel-line)">
                        {[...report.daily].reverse().map((day) => <div key={day.date} className="flex items-center gap-3 border-b border-(--channel-line) px-3 py-1.5 text-xs last:border-b-0">
                            <span className="w-24 shrink-0 tabular-nums text-(--channel-secondary)">{day.date}</span>
                            <span className="flex-1 tabular-nums">{day.tasks} 次</span>
                            <span className="w-16 shrink-0 text-right tabular-nums text-(--channel-secondary)">{day.succeeded} 成功</span>
                            <span className={cn("w-16 shrink-0 text-right tabular-nums", day.failed > 0 ? "text-destructive" : "text-(--channel-secondary)")}>{day.failed} 失败</span>
                            <span className="w-20 shrink-0 text-right tabular-nums">{day.credits} 积分</span>
                        </div>)}
                    </div> : <p className="rounded-lg border border-(--channel-line) py-8 text-center text-sm text-(--channel-secondary)">这段时间还没有生成记录。</p>}
                </section>

                <div className="grid gap-4 lg:grid-cols-2">
                    <section>
                        <h3 className="m-0 mb-2 text-sm font-semibold">按用户</h3>
                        {report.users.length ? <div className="thin-scrollbar max-h-64 overflow-auto overscroll-contain rounded-lg border border-(--channel-line)">
                            {report.users.map((user) => <div key={user.userId} className="flex items-center gap-3 border-b border-(--channel-line) px-3 py-2 text-xs last:border-b-0">
                                <span className="min-w-0 flex-1 truncate text-sm">{user.username}</span>
                                <span className="shrink-0 tabular-nums">{user.tasks} 次</span>
                                <span className={cn("w-14 shrink-0 text-right tabular-nums", user.failed > 0 ? "text-destructive" : "text-(--channel-secondary)")}>{user.failed} 失败</span>
                                <span className="w-20 shrink-0 text-right tabular-nums">{user.credits} 积分</span>
                            </div>)}
                        </div> : <p className="rounded-lg border border-(--channel-line) py-6 text-center text-sm text-(--channel-secondary)">暂无数据。</p>}
                    </section>
                    <section>
                        <h3 className="m-0 mb-2 text-sm font-semibold">按模型</h3>
                        {report.models.length ? <div className="thin-scrollbar max-h-64 overflow-auto overscroll-contain rounded-lg border border-(--channel-line)">
                            {report.models.map((item) => <div key={`${item.model}:${item.kind}`} className="flex items-center gap-3 border-b border-(--channel-line) px-3 py-2 text-xs last:border-b-0">
                                <span className="min-w-0 flex-1 truncate text-sm" title={item.model}>{item.model}</span>
                                <span className="shrink-0 tabular-nums">{item.tasks} 次</span>
                                <span className={cn("w-14 shrink-0 text-right tabular-nums", item.failed > 0 ? "text-destructive" : "text-(--channel-secondary)")}>{item.failed} 失败</span>
                                <span className="w-20 shrink-0 text-right tabular-nums">{item.credits} 积分</span>
                            </div>)}
                        </div> : <p className="rounded-lg border border-(--channel-line) py-6 text-center text-sm text-(--channel-secondary)">暂无数据。</p>}
                    </section>
                </div>
            </>}
    </div>;
}
