import { useEffect, useState } from "react";
import { Loader2, LockKeyhole, UserPlus, UserRound } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";

import { fetchAuthConfig, register, signIn, type SessionUser } from "../../services/auth/client";

type Mode = "sign-in" | "sign-up";

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;

/**
 * 登录页。沿用工作台的视觉语言：点阵背景、居中卡片、语义色 token。
 * 登录/注册成功后由调用方接手启动流程，不再整页刷新。
 */
export default function LoginPage({ onSignedIn, onBack }: { onSignedIn: (user: SessionUser) => void; onBack?: () => void }) {
    const [mode, setMode] = useState<Mode>("sign-in");
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [registerEnabled, setRegisterEnabled] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // 注册入口由服务端开关决定，关着就完全不出现在界面上。
    useEffect(() => {
        let alive = true;
        void fetchAuthConfig().then((config) => { if (alive) setRegisterEnabled(config.registerEnabled); });
        return () => { alive = false; };
    }, []);

    function switchMode(next: Mode) {
        setMode(next);
        setPassword("");
        setConfirm("");
        setError(null);
    }

    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (pending) return;
        const name = username.trim();
        if (!name || !password) return;
        if (mode === "sign-up") {
            if (!USERNAME_PATTERN.test(name)) return void setError("用户名需为 3–32 位字母、数字、下划线或连字符。");
            if (password.length < 8) return void setError("密码至少 8 位。");
            if (password !== confirm) return void setError("两次输入的密码不一致。");
        }
        setPending(true);
        setError(null);
        const result = mode === "sign-in" ? await signIn(name, password) : await register(name, password);
        setPending(false);
        if (result.ok) onSignedIn(result.user);
        else setError(result.message);
    }

    const signingUp = mode === "sign-up";
    const disabled = pending || !username.trim() || !password || (signingUp && !confirm);

    return (
        <div className="flex h-screen flex-col bg-background text-foreground">
            <main className="flex flex-1 items-center justify-center bg-background bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] px-6 py-10 [background-size:16px_16px] dark:bg-[radial-gradient(rgba(245,245,244,.16)_1px,transparent_1px)]">
                <section className="w-full max-w-sm rounded-xl border border-stone-200 bg-white p-8 shadow-sm dark:border-stone-800 dark:bg-stone-900">
                    <div className="mx-auto mb-5 flex size-11 items-center justify-center rounded-lg bg-stone-950 text-white dark:bg-stone-100 dark:text-stone-950">
                        <span aria-hidden className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />
                    </div>
                    <h1 className="text-center text-xl font-semibold tracking-normal">无限画布</h1>
                    <p className="mt-2 text-center text-sm leading-6 text-stone-500 dark:text-stone-400">
                        {signingUp ? "创建账号后即可开始创作" : "登录后继续你的画布"}
                    </p>

                    <form className="mt-7 space-y-3" onSubmit={submit}>
                        <div className="space-y-1.5">
                            <Label htmlFor="access-username" className="text-xs text-stone-500 dark:text-stone-400">用户名</Label>
                            <Input
                                id="access-username"
                                autoFocus
                                type="text"
                                autoComplete="username"
                                spellCheck={false}
                                autoCapitalize="none"
                                value={username}
                                onChange={(event) => setUsername(event.target.value)}
                                placeholder="your-name"
                                disabled={pending}
                                aria-invalid={error ? true : undefined}
                            />
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="access-password" className="text-xs text-stone-500 dark:text-stone-400">密码</Label>
                            <Input
                                id="access-password"
                                type="password"
                                autoComplete={signingUp ? "new-password" : "current-password"}
                                value={password}
                                onChange={(event) => setPassword(event.target.value)}
                                placeholder="••••••••"
                                disabled={pending}
                                aria-invalid={error ? true : undefined}
                            />
                        </div>
                        {signingUp ? (
                            <div className="space-y-1.5">
                                <Label htmlFor="access-confirm" className="text-xs text-stone-500 dark:text-stone-400">确认密码</Label>
                                <Input
                                    id="access-confirm"
                                    type="password"
                                    autoComplete="new-password"
                                    value={confirm}
                                    onChange={(event) => setConfirm(event.target.value)}
                                    placeholder="••••••••"
                                    disabled={pending}
                                    aria-invalid={error ? true : undefined}
                                />
                            </div>
                        ) : null}

                        {error ? (
                            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-600 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
                                {error}
                            </p>
                        ) : null}

                        <Button type="submit" className="w-full" disabled={disabled}>
                            {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : signingUp ? <UserPlus aria-hidden className="size-4" /> : <LockKeyhole aria-hidden className="size-4" />}
                            {pending ? (signingUp ? "正在创建…" : "正在登录…") : signingUp ? "创建账号" : "登录"}
                        </Button>
                    </form>

                    {registerEnabled ? (
                        <p className="mt-6 text-center text-xs leading-5 text-stone-500 dark:text-stone-400">
                            {signingUp ? "已有账号？" : "还没有账号？"}
                            <button
                                type="button"
                                className="ml-1 font-medium text-stone-900 underline-offset-4 hover:underline disabled:pointer-events-none disabled:opacity-50 dark:text-stone-100"
                                onClick={() => switchMode(signingUp ? "sign-in" : "sign-up")}
                                disabled={pending}
                            >
                                {signingUp ? "返回登录" : "立即注册"}
                            </button>
                        </p>
                    ) : (
                        <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-[11px] leading-5 text-stone-400 dark:text-stone-500">
                            <UserRound aria-hidden className="size-3" />
                            仅限授权人员使用
                        </p>
                    )}

                    {onBack ? (
                        <p className="mt-4 text-center">
                            <button type="button" onClick={onBack} disabled={pending}
                                className="text-xs text-stone-400 underline-offset-4 transition hover:text-stone-600 hover:underline disabled:pointer-events-none disabled:opacity-50 dark:text-stone-500 dark:hover:text-stone-300">
                                返回首页浏览素材
                            </button>
                        </p>
                    ) : null}
                </section>
            </main>
        </div>
    );
}
