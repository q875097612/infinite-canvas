import { useState } from "react";
import { KeyRound, LogOut, UserRound } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { ChangePasswordForm } from "@workbench/components/account/change-password-form";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { fetchMe, signOut } from "../../services/auth/client";
import { useAuthStore } from "../../stores/use-auth-store";
import { useCreditsStore } from "../../stores/use-credits-store";

/** 与顶栏其它图标按钮保持一致。 */
const actionButtonClassName = "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-600 transition-colors hover:bg-black/5 hover:text-stone-950 disabled:cursor-not-allowed disabled:opacity-40 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-white [&_svg]:size-4";

/**
 * 账号入口：显示当前用户与可用积分，可退出登录。
 * 本地 CLI 用法没有登录态（没有 users 表），此时整块不渲染。
 */
export function AccountMenu({ className, style }: { className?: string; style?: React.CSSProperties }) {
    const user = useAuthStore((state) => state.user);
    const [pending, setPending] = useState(false);
    const [passwordOpen, setPasswordOpen] = useState(false);
    if (!user) return null;

    const initial = user.username.slice(0, 1).toUpperCase();
    const credits = typeof user.credits === "number" ? user.credits : null;

    // 打开菜单时刷新一次：积分在别处生成后就会变，登录时拿到的那份会过时。
    const refresh = async () => {
        void useCreditsStore.getState().refresh();
        const session = await fetchMe();
        if (session.status === "signed-in") useAuthStore.getState().setUser(session.user);
    };

    const leave = async () => {
        if (pending) return;
        setPending(true);
        await signOut();
        // 退出后整页重来：画布会话、订阅和内存里的数据都该随账号一起清掉。
        location.reload();
    };

    return (
        <>
            <Popover onOpenChange={(open) => { if (open) void refresh(); }}>
                <PopoverTrigger asChild>
                    <button type="button" className={cn(actionButtonClassName, className)} style={style} aria-label={`账号 ${user.username}`} title={user.username}>
                        <UserRound aria-hidden />
                    </button>
                </PopoverTrigger>
                <PopoverContent align="end" sideOffset={6} className="workbench-dialog w-56 rounded-xl p-3">
                    <div className="flex items-center gap-2">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-stone-950 text-xs font-semibold text-white dark:bg-stone-100 dark:text-stone-950">{initial}</span>
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium leading-5">{user.username}</p>
                            <p className="text-[11px] leading-4 text-stone-500 dark:text-stone-400">{user.role === "admin" ? "管理员" : "成员"}</p>
                        </div>
                    </div>
                    {credits !== null ? (
                        <div className="mt-2 flex items-center justify-between rounded-lg bg-stone-100 px-2.5 py-1.5 text-xs dark:bg-stone-800">
                            <span className="text-stone-500 dark:text-stone-400">可用积分</span>
                            <span className={cn("font-medium tabular-nums", credits <= 0 && "text-red-600 dark:text-red-400")}>{credits}</span>
                        </div>
                    ) : null}
                    <div className="mt-3 space-y-1.5">
                        <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => setPasswordOpen(true)}>
                            <KeyRound aria-hidden className="size-4" />
                            修改密码
                        </Button>
                        <Button type="button" variant="outline" size="sm" className="w-full" disabled={pending} onClick={() => void leave()}>
                            <LogOut aria-hidden className="size-4" />
                            {pending ? "正在退出…" : "退出登录"}
                        </Button>
                    </div>
                </PopoverContent>
            </Popover>
            <Dialog open={passwordOpen} onOpenChange={setPasswordOpen}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader>
                        <DialogTitle>修改密码</DialogTitle>
                    </DialogHeader>
                    <ChangePasswordForm submitLabel="保存" onChanged={(next) => {
                        useAuthStore.getState().setUser(next);
                        setPasswordOpen(false);
                        toast.success("密码已修改", workbenchMessageOptions.success);
                    }} />
                </DialogContent>
            </Dialog>
        </>
    );
}
