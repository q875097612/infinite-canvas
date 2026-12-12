import { useEffect, useState } from "react";
import { Check, Copy, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { createUser, grantCredits, listUsers, resetPassword, updateUser, type AdminUser } from "@workbench/services/api/admin-users";
import { createInvite, fetchRegistrationMode, listInvites, revokeInvite, setRegistrationMode, type InviteItem, type RegistrationMode } from "@workbench/services/api/registration";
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
        <RegistrationSettings />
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

const modeText: Record<RegistrationMode, string> = {
    closed: "只能由管理员建号",
    open: "任何人都能注册",
    invite: "需要管理员发放的邀请码",
};

/** 注册开关：关闭 / 开放 / 需要邀请码，保存在服务端。 */
function RegistrationSettings() {
    const [mode, setMode] = useState<RegistrationMode | null>(null);
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        void fetchRegistrationMode().then(setMode).catch(() => setMode("closed"));
    }, []);

    const change = async (next: RegistrationMode) => {
        if (busy || !mode || next === mode) return;
        setBusy(true);
        try {
            await setRegistrationMode(next);
            setMode(next);
            toast.success(`注册已设为：${modeText[next]}`, workbenchMessageOptions.success);
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "注册模式没有保存成功。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };

    return <>
        <div className="mb-3 flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-(--channel-line) px-3 py-2">
            <span className="text-xs text-(--channel-secondary)">注册</span>
            <Select value={mode ?? "closed"} onValueChange={(value) => void change(value as RegistrationMode)} disabled={busy || !mode}>
                <SelectTrigger size="sm" aria-label="注册模式" className="w-28"><SelectValue /></SelectTrigger>
                <SelectContent>
                    <SelectItem value="closed">关闭</SelectItem>
                    <SelectItem value="open">开放</SelectItem>
                    <SelectItem value="invite">邀请码</SelectItem>
                </SelectContent>
            </Select>
            <span className="min-w-0 flex-1 truncate text-xs text-(--channel-secondary)">{mode ? modeText[mode] : "读取中…"}</span>
            <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)}>邀请码</Button>
        </div>
        <InviteDialog open={open} onOpenChange={setOpen} />
    </>;
}

function InviteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const [items, setItems] = useState<InviteItem[] | null>(null);
    const [note, setNote] = useState("");
    const [maxUses, setMaxUses] = useState("1");
    const [days, setDays] = useState("");
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState<string | null>(null);

    const load = async () => {
        try { setItems(await listInvites()); } catch { setItems([]); }
    };

    useEffect(() => { if (open) { setItems(null); void load(); } }, [open]);

    const create = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await createInvite({ note: note.trim() || undefined, maxUses: Number(maxUses) || 1, expiresInDays: days.trim() ? Number(days) : undefined });
            setNote("");
            setMaxUses("1");
            setDays("");
            await load();
            toast.success("邀请码已生成", workbenchMessageOptions.success);
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "邀请码没有生成成功。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };

    const revoke = async (code: string) => {
        if (busy) return;
        setBusy(true);
        try {
            await revokeInvite(code);
            await load();
            toast.success("邀请码已撤销", workbenchMessageOptions.success);
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "邀请码没有撤销成功。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };

    const copy = async (code: string) => {
        try {
            await navigator.clipboard.writeText(code);
            setCopied(code);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error("复制失败，请手动选择复制。", workbenchMessageOptions.error);
        }
    };

    return <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-xl">
            <DialogHeader>
                <DialogTitle>邀请码</DialogTitle>
            </DialogHeader>
            <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 text-xs text-(--channel-secondary)">备注<Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="给谁用" className="h-8 w-32" /></label>
                <label className="grid gap-1 text-xs text-(--channel-secondary)">可用次数<Input type="number" min={1} max={10000} step={1} value={maxUses} onChange={(event) => setMaxUses(event.target.value)} className="h-8 w-20" /></label>
                <label className="grid gap-1 text-xs text-(--channel-secondary)">有效天数<Input type="number" min={1} max={365} step={1} value={days} onChange={(event) => setDays(event.target.value)} placeholder="永久" className="h-8 w-20" /></label>
                <Button type="button" size="sm" disabled={busy} onClick={() => void create()}>
                    {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}生成
                </Button>
            </div>
            <div className="thin-scrollbar max-h-64 overflow-auto overscroll-contain rounded-lg border border-(--channel-line)">
                {!items ? <div className="flex items-center justify-center gap-2 py-6 text-sm text-(--channel-secondary)"><Loader2 aria-hidden className="size-4 animate-spin" />读取中…</div>
                    : !items.length ? <p className="m-0 py-6 text-center text-sm text-(--channel-secondary)">还没有邀请码，先在上面生成一个。</p>
                    : items.map((item) => <div key={item.code} className="flex items-center gap-2 border-b border-(--channel-line) px-2 py-1.5 text-xs last:border-b-0">
                        <code className="shrink-0 font-mono text-sm tracking-wider">{item.code}</code>
                        <Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label={`复制邀请码 ${item.code}`} onClick={() => void copy(item.code)}>
                            {copied === item.code ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
                        </Button>
                        <span className="min-w-0 flex-1 truncate text-(--channel-secondary)" title={item.note ?? undefined}>{item.note ?? ""}</span>
                        <span className="shrink-0 tabular-nums text-(--channel-secondary)">{item.used}/{item.maxUses} 次</span>
                        <span className="w-20 shrink-0 text-right tabular-nums text-(--channel-secondary)">{item.expiresAt ? item.expiresAt.slice(0, 10) : "永久"}</span>
                        <span className={cn("w-10 shrink-0 text-right", item.disabled || item.used >= item.maxUses ? "text-destructive" : "text-(--channel-secondary)")}>{item.disabled ? "停用" : item.used >= item.maxUses ? "用完" : "有效"}</span>
                        {item.disabled ? null : <Button type="button" variant="ghost" size="xs" className="shrink-0 text-destructive hover:text-destructive" disabled={busy} onClick={() => void revoke(item.code)}>撤销</Button>}
                    </div>)}
            </div>
            <p className="m-0 text-xs leading-5 text-(--channel-secondary)">只在「邀请码」注册模式下生效，注册一次消耗一次；撤销后立即失效。</p>
        </DialogContent>
    </Dialog>;
}
