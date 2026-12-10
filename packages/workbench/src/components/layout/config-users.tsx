import { useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { createUser, grantCredits, listUsers, resetPassword, updateUser, type AdminUser } from "@workbench/services/api/admin-users";
import { useAuthStore } from "@workbench/stores/use-auth-store";

const GB = 1024 ** 3;

function quotaLabel(bytes: number | null) {
    return bytes === null ? "不限" : `${Number((bytes / GB).toFixed(1))} GB`;
}

function usedLabel(bytes: number) {
    if (bytes >= GB) return `${Number((bytes / GB).toFixed(2))} GB`;
    if (bytes >= 1024 ** 2) return `${Number((bytes / 1024 ** 2).toFixed(1))} MB`;
    return `${Math.round(bytes / 1024)} KB`;
}

/** 管理员用户管理：充值、重置密码、禁用与配额。普通用户看不到这个页签。 */
export function ConfigUsers() {
    const [items, setItems] = useState<AdminUser[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [creating, setCreating] = useState(false);
    const selfId = useAuthStore((state) => state.user?.id);

    const load = async () => {
        setRefreshing(true);
        try {
            setItems(await listUsers());
            setError(null);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "用户列表暂时无法加载。");
        } finally {
            setRefreshing(false);
        }
    };

    useEffect(() => { void load(); }, []);

    const apply = (next: AdminUser) => setItems((current) => current?.map((item) => item.id === next.id ? next : item) ?? null);
    const fail = (cause: unknown) => toast.error(cause instanceof Error ? cause.message : "操作没有成功，请稍后重试。", workbenchMessageOptions.error);

    return <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-3 flex shrink-0 items-center justify-between gap-3">
            <span className="text-sm text-(--channel-secondary)">{items ? `${items.length} 个账号` : "读取中…"}</span>
            <div className="flex items-center gap-1">
                <Button type="button" variant="outline" size="xs" onClick={() => setCreating((value) => !value)}>
                    <Plus aria-hidden className="size-3.5" />
                    新建用户
                </Button>
                <Button type="button" variant="ghost" size="xs" disabled={refreshing} onClick={() => void load()}>
                    <RefreshCw aria-hidden className={cn("size-3.5", refreshing && "animate-spin")} />
                    刷新
                </Button>
            </div>
        </div>
        {creating ? <CreateUserForm onCreated={(user) => { setCreating(false); setItems((current) => current ? [user, ...current] : [user]); }} onCancel={() => setCreating(false)} onError={fail} /> : null}
        {error ? <p className="rounded-lg border border-(--channel-line) py-8 text-center text-sm text-(--channel-secondary)">{error}</p> : !items ? <div className="flex items-center justify-center gap-2 py-10 text-sm text-(--channel-secondary)"><Loader2 aria-hidden className="size-4 animate-spin" />读取中…</div> : <div className="thin-scrollbar grid min-h-0 flex-1 content-start gap-2 overflow-auto overscroll-contain">
            {items.map((user) => <article key={user.id} className="flex items-center gap-3 rounded-lg border border-(--channel-line) px-3 py-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background">{user.username.slice(0, 1).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{user.username}</p>
                    <p className="truncate text-xs text-(--channel-secondary)">
                        {user.role === "admin" ? "管理员" : "成员"}
                        <span className="mx-1.5 opacity-40">·</span>
                        {user.disabled ? <span className="text-destructive">已禁用</span> : `可用 ${user.available} 积分`}
                        <span className="mx-1.5 opacity-40">·</span>
                        {usedLabel(user.usedBytes)} / {quotaLabel(user.quotaBytes)}
                    </p>
                </div>
                <UserActions user={user} self={user.id === selfId} onUpdated={apply} onError={fail} />
            </article>)}
        </div>}
    </div>;
}

function UserActions({ user, self, onUpdated, onError }: { user: AdminUser; self: boolean; onUpdated: (user: AdminUser) => void; onError: (cause: unknown) => void }) {
    const [credits, setCredits] = useState("10");
    const [quota, setQuota] = useState(user.quotaBytes === null ? "" : String(Number((user.quotaBytes / GB).toFixed(1))));
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);

    const run = async (task: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        try { await task(); } catch (cause) { onError(cause); } finally { setBusy(false); }
    };

    const changeCredits = (sign: 1 | -1) => run(async () => {
        const amount = Number(credits) * sign;
        if (!Number.isInteger(amount) || amount === 0) return void toast.error("请输入正整数积分。", workbenchMessageOptions.error);
        const result = await grantCredits(user.id, amount);
        onUpdated({ ...user, balance: result.balance, available: result.available });
        toast.success(`${sign > 0 ? "已增加" : "已扣减"} ${Math.abs(amount)} 积分`, workbenchMessageOptions.success);
    });

    const saveQuota = () => run(async () => {
        const value = quota.trim() === "" ? null : Math.round(Number(quota) * GB);
        if (value !== null && (!Number.isFinite(value) || value < 0)) return void toast.error("配额需为非负数字。", workbenchMessageOptions.error);
        const result = await updateUser(user.id, { quotaBytes: value });
        onUpdated(result.user);
        toast.success("配额已保存", workbenchMessageOptions.success);
    });

    const savePassword = () => run(async () => {
        if (password.length < 8) return void toast.error("密码至少 8 位。", workbenchMessageOptions.error);
        await resetPassword(user.id, password);
        setPassword("");
        toast.success("密码已重置，该用户需要重新登录", workbenchMessageOptions.success);
    });

    const toggleDisabled = () => run(async () => {
        const result = await updateUser(user.id, { disabled: !user.disabled });
        onUpdated(result.user);
        toast.success(result.user.disabled ? "已禁用该账号" : "已恢复该账号", workbenchMessageOptions.success);
    });

    return <Popover>
        <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="xs" disabled={busy}>管理</Button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={6} className="workbench-dialog w-64 space-y-4 rounded-xl p-3">
            <div className="space-y-1.5">
                <p className="text-xs font-medium">积分</p>
                <div className="flex items-center gap-1.5">
                    <Input type="number" min={1} step={1} value={credits} onChange={(event) => setCredits(event.target.value)} aria-label="积分数量" className="h-8" />
                    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => changeCredits(1)}>增加</Button>
                    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => changeCredits(-1)}>扣减</Button>
                </div>
            </div>
            <div className="space-y-1.5">
                <p className="text-xs font-medium">配额（GB，留空不限）</p>
                <div className="flex items-center gap-1.5">
                    <Input type="number" min={0} step={1} value={quota} onChange={(event) => setQuota(event.target.value)} aria-label="配额 GB" className="h-8" />
                    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={saveQuota}>保存</Button>
                </div>
            </div>
            <div className="space-y-1.5">
                <p className="text-xs font-medium">重置密码</p>
                <div className="flex items-center gap-1.5">
                    <Input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} aria-label="新密码" className="h-8" />
                    <Button type="button" size="xs" variant="outline" disabled={busy || !password} onClick={savePassword}>重置</Button>
                </div>
            </div>
            <Button type="button" size="xs" variant={user.disabled ? "outline" : "ghost"} className={cn("w-full", !user.disabled && "text-destructive hover:text-destructive")} disabled={busy || self} onClick={toggleDisabled}>
                {user.disabled ? "恢复账号" : self ? "不能禁用自己" : "禁用账号"}
            </Button>
        </PopoverContent>
    </Popover>;
}

/** 管理员建号：用户名 + 临时密码 + 角色。对方首次登录会被要求改掉临时密码。 */
function CreateUserForm({ onCreated, onCancel, onError }: { onCreated: (user: AdminUser) => void; onCancel: () => void; onError: (cause: unknown) => void }) {
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [role, setRole] = useState<"user" | "admin">("user");
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        if (busy) return;
        if (!/^[A-Za-z0-9_-]{3,32}$/.test(username.trim())) { onError(new Error("用户名需为 3–32 位字母、数字、下划线或连字符。")); return; }
        if (password.length < 8) { onError(new Error("初始密码至少 8 位。")); return; }
        setBusy(true);
        try {
            onCreated(await createUser({ username: username.trim(), password, role }));
        } catch (cause) {
            onError(cause);
        } finally {
            setBusy(false);
        }
    };

    return <form className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-(--channel-line) p-2.5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Input autoFocus value={username} onChange={(event) => setUsername(event.target.value)} placeholder="用户名" aria-label="新用户名" className="h-8 min-w-0 flex-1 sm:max-w-44" />
        <Input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="临时密码（至少 8 位）" aria-label="初始密码" className="h-8 min-w-0 flex-1 sm:max-w-56" />
        <Select value={role} onValueChange={(value) => setRole(value as "user" | "admin")}>
            <SelectTrigger size="sm" aria-label="角色" className="w-24"><SelectValue /></SelectTrigger>
            <SelectContent>
                <SelectItem value="user">成员</SelectItem>
                <SelectItem value="admin">管理员</SelectItem>
            </SelectContent>
        </Select>
        <Button type="submit" size="sm" disabled={busy || !username.trim() || password.length < 8}>{busy ? <Loader2 aria-hidden className="animate-spin" /> : null}创建</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>取消</Button>
    </form>;
}
