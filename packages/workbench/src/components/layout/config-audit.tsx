import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { listAudit, type AuditItem } from "@workbench/services/api/audit";

const actionLabels: Record<string, string> = {
    "user.create": "新建用户",
    "user.grant": "调整积分",
    "user.update": "修改账号",
    "user.password": "重置密码",
    "pricing.set": "修改定价",
    "pricing.clear": "清除定价",
    "channels.save": "更新系统渠道",
    "registration.mode": "修改注册模式",
    "invite.create": "生成邀请码",
    "invite.revoke": "撤销邀请码",
    "register": "注册",
};

const modeLabels: Record<string, string> = { closed: "关闭注册", open: "开放注册", invite: "邀请码注册" };

function parseDetail(detail: string | null): Record<string, unknown> | null {
    if (!detail) return null;
    try {
        const value = JSON.parse(detail);
        return value && typeof value === "object" ? value as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

/** 把 detail 压成一句人话；没有则返回 null。 */
function describe(item: AuditItem): string | null {
    const detail = parseDetail(item.detail);
    if (!detail) return null;
    switch (item.action) {
        case "user.grant": {
            const amount = Number(detail.amount);
            return `${amount > 0 ? "+" : ""}${amount} 积分，余额 ${detail.balance ?? "?"}`;
        }
        case "user.update": {
            const parts: string[] = [];
            if (typeof detail.disabled === "boolean") parts.push(detail.disabled ? "禁用账号" : "恢复账号");
            if ("quotaBytes" in detail) parts.push(detail.quotaBytes === null ? "配额不限" : `配额 ${Math.round(Number(detail.quotaBytes) / 1024 ** 3 * 10) / 10} GB`);
            return parts.join("，") || null;
        }
        case "pricing.set": return `${Number(detail.credits)} 积分`;
        case "registration.mode": return modeLabels[String(detail.mode)] ?? String(detail.mode);
        case "invite.create": return `${detail.maxUses ?? 1} 次${detail.expiresAt ? `，到期 ${String(detail.expiresAt).slice(0, 10)}` : "，永久"}`;
        case "channels.save": return `${Array.isArray(detail.channels) ? detail.channels.length : 0} 个渠道`;
        case "user.create": return `${detail.role === "admin" ? "管理员" : "成员"}`;
        default: return null;
    }
}

/** 管理员操作记录：谁在什么时候改了什么。只看元数据，不含密钥与密码。 */
export function ConfigAudit() {
    const [items, setItems] = useState<AuditItem[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);

    const load = async () => {
        setRefreshing(true);
        try {
            setItems(await listAudit(200));
            setError(null);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "操作记录暂时无法读取。");
        } finally {
            setRefreshing(false);
        }
    };

    useEffect(() => { void load(); }, []);

    return <div className="flex min-h-0 flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-(--channel-secondary)">{items ? `${items.length} 条记录` : "读取中…"}</span>
            <Button type="button" variant="ghost" size="xs" disabled={refreshing} onClick={() => void load()}>
                <RefreshCw aria-hidden className={cn("size-3.5", refreshing && "animate-spin")} />
                刷新
            </Button>
        </div>
        {error ? <p className="rounded-lg border border-(--channel-line) py-8 text-center text-sm text-(--channel-secondary)">{error}</p>
            : !items ? <div className="flex items-center justify-center gap-2 py-10 text-sm text-(--channel-secondary)"><Loader2 aria-hidden className="size-4 animate-spin" />读取中…</div>
            : !items.length ? <p className="rounded-lg border border-(--channel-line) py-10 text-center text-sm text-(--channel-secondary)">还没有操作记录。</p>
            : <div className="thin-scrollbar min-h-0 flex-1 overflow-auto overscroll-contain rounded-lg border border-(--channel-line)">
                {items.map((item) => <div key={item.id} className="flex flex-col gap-1 border-b border-(--channel-line) px-3 py-2 text-xs last:border-b-0 sm:flex-row sm:items-center sm:gap-3">
                    <time className="w-36 shrink-0 tabular-nums text-(--channel-secondary)" dateTime={item.createdAt}>{item.createdAt.replace("T", " ").slice(0, 19)}</time>
                    <span className="w-28 shrink-0 truncate">{item.actorName}</span>
                    <span className="shrink-0 font-medium">{actionLabels[item.action] ?? item.action}</span>
                    {item.targetName ? <span className="min-w-0 truncate text-(--channel-secondary)">{item.targetName}</span> : item.targetId ? <span className="min-w-0 truncate text-(--channel-secondary)">{item.targetId}</span> : null}
                    {describe(item) ? <span className="min-w-0 flex-1 truncate text-(--channel-secondary)">{describe(item)}</span> : null}
                </div>)}
            </div>}
    </div>;
}
