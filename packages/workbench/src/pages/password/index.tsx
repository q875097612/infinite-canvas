import { KeyRound } from "lucide-react";

import type { SessionUser } from "@workbench/services/auth/client";
import { ChangePasswordForm } from "@workbench/components/account/change-password-form";

/**
 * 管理员设过临时密码时，登录后先停在这里把密码换掉。
 * 视觉与登录页一致：点阵背景、居中卡片、语义色 token。
 */
export default function SetPasswordPage({ user, onChanged, onSignOut }: { user: SessionUser; onChanged: (user: SessionUser) => void; onSignOut: () => void }) {
    return (
        <div className="flex h-screen flex-col bg-background text-foreground">
            <main className="flex flex-1 items-center justify-center bg-background bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] px-6 py-10 [background-size:16px_16px] dark:bg-[radial-gradient(rgba(245,245,244,.16)_1px,transparent_1px)]">
                <section className="w-full max-w-sm rounded-xl border border-stone-200 bg-white p-8 shadow-sm dark:border-stone-800 dark:bg-stone-900">
                    <div className="mx-auto mb-5 flex size-11 items-center justify-center rounded-lg bg-stone-950 text-white dark:bg-stone-100 dark:text-stone-950">
                        <KeyRound aria-hidden className="size-5" />
                    </div>
                    <h1 className="text-center text-xl font-semibold tracking-normal">设置新密码</h1>
                    <p className="mt-2 text-center text-xs leading-5 text-stone-500 dark:text-stone-400">{user.username}</p>

                    <div className="mt-8">
                        <ChangePasswordForm submitLabel="保存并进入" onChanged={onChanged} />
                    </div>

                    <p className="mt-6 text-center">
                        <button
                            type="button"
                            onClick={onSignOut}
                            className="text-xs text-stone-400 underline-offset-4 transition hover:text-stone-600 hover:underline dark:text-stone-500 dark:hover:text-stone-300"
                        >
                            退出登录
                        </button>
                    </p>
                </section>
            </main>
        </div>
    );
}
