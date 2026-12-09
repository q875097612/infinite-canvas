import { useState } from "react";
import { Loader2, LockKeyhole } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";

import { signIn } from "../../services/auth/client";

/**
 * 登录页。沿用工作台的视觉语言：点阵背景、居中卡片、语义色 token。
 * 登录成功后由调用方刷新页面，重新走一遍启动流程。
 */
export default function LoginPage({ onSignedIn }: { onSignedIn: () => void }) {
    const [password, setPassword] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (pending || !password) return;
        setPending(true);
        setError(null);
        const result = await signIn(password);
        setPending(false);
        if (result.ok) onSignedIn();
        else setError(result.message);
    }

    return (
        <div className="flex h-screen flex-col bg-background text-foreground">
            <main className="flex flex-1 items-center justify-center bg-background bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] px-6 py-10 [background-size:16px_16px] dark:bg-[radial-gradient(rgba(245,245,244,.16)_1px,transparent_1px)]">
                <section className="w-full max-w-sm rounded-xl border border-stone-200 bg-white p-8 shadow-sm dark:border-stone-800 dark:bg-stone-900">
                    <div className="mx-auto mb-5 flex size-11 items-center justify-center rounded-lg bg-stone-950 text-white dark:bg-stone-100 dark:text-stone-950">
                        <span aria-hidden className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />
                    </div>
                    <h1 className="text-center text-xl font-semibold tracking-normal">无限画布</h1>
                    <p className="mt-2 text-center text-sm leading-6 text-stone-500 dark:text-stone-400">请输入访问密码以继续</p>

                    <form className="mt-7 space-y-3" onSubmit={submit}>
                        <div className="space-y-1.5">
                            <Label htmlFor="access-password" className="text-xs text-stone-500 dark:text-stone-400">访问密码</Label>
                            <Input
                                id="access-password"
                                autoFocus
                                type="password"
                                autoComplete="current-password"
                                value={password}
                                onChange={(event) => setPassword(event.target.value)}
                                placeholder="••••••••"
                                disabled={pending}
                                aria-invalid={error ? true : undefined}
                            />
                        </div>

                        {error ? (
                            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-600 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
                                {error}
                            </p>
                        ) : null}

                        <Button type="submit" className="w-full" disabled={pending || !password}>
                            {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <LockKeyhole aria-hidden className="size-4" />}
                            {pending ? "正在登录…" : "登录"}
                        </Button>
                    </form>

                    <p className="mt-6 text-center text-[11px] leading-5 text-stone-400 dark:text-stone-500">仅限授权人员使用</p>
                </section>
            </main>
        </div>
    );
}
