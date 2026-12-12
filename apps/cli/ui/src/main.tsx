import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";

import LoginPage from "@infinite-canvas/workbench/pages/login";
import LandingPage from "@infinite-canvas/workbench/pages/landing";
import SetPasswordPage from "@infinite-canvas/workbench/pages/password";
import { fetchMe, signOut, type SessionUser } from "@infinite-canvas/workbench/services/auth/client";
import { startLocal } from "@infinite-canvas/workbench/startup/local";
import { useAuthStore } from "@infinite-canvas/workbench/stores/use-auth-store";

const root = document.getElementById("root")!;
// 登录页与主应用共用同一个 root：登录成功后只替换组件树，不再整页刷新，
// 省掉一次 HTML 回源和整个 JS 包重新加载（经 Cloudflare 隧道时这一步要 1-2 秒）。
const reactRoot = createRoot(root);

function Frame({ children }: { children: React.ReactNode }) {
    return <React.StrictMode>{children}</React.StrictMode>;
}

function showFailure(message: string) {
    reactRoot.render(
        <Frame>
            <div className="flex h-screen items-center justify-center bg-background px-6 text-center text-foreground">
                <div className="max-w-md space-y-4">
                    <p className="text-sm leading-6 text-stone-500 dark:text-stone-400">{message}</p>
                    <button
                        type="button"
                        className="inline-flex h-9 items-center rounded-lg bg-stone-950 px-4 text-sm font-medium text-white hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-950 dark:hover:bg-stone-200"
                        onClick={() => location.reload()}
                    >
                        重试
                    </button>
                </div>
            </div>
        </Frame>,
    );
}

function showEntering() {
    reactRoot.render(
        <Frame>
            <div className="flex h-screen items-center justify-center bg-background text-foreground">
                <span className="inline-flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
                    <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-stone-300 border-t-transparent" />
                    正在进入…
                </span>
            </div>
        </Frame>,
    );
}

async function enterApp() {
    showEntering();
    try {
        await startLocal();
        const { mountApp } = await import("./bootstrap");
        mountApp(reactRoot);
    } catch (error) {
        // 技术细节只进控制台，界面上给一句能看懂的；同时留一份给"重试"后排查。
        console.error("[workbench] startup failed", error);
        try { localStorage.setItem("infinite-canvas:startup-error", error instanceof Error ? `${error.name}: ${error.message}` : String(error)); } catch { /* 隐私模式下写不进去 */ }
        showFailure("无法打开工作台，请稍后重试。");
    }}

/** 未登录：先给只读首页，素材可以浏览；点任何创作入口再进登录页。 */
function showLanding() {
    reactRoot.render(
        <Frame>
            <LandingPage onSignIn={showLogin} />
        </Frame>,
    );
}

function showLogin() {
    reactRoot.render(
        <Frame>
            <LoginPage
                onSignedIn={(user) => {
                    useAuthStore.getState().setUser(user);
                    // 管理员设的临时密码：先改密再进工作台。
                    if (user.mustChangePassword) { showSetPassword(user); return; }
                    void enterApp();
                }}
                onBack={showLanding}
            />
        </Frame>,
    );
}

function showSetPassword(user: SessionUser) {
    reactRoot.render(
        <Frame>
            <SetPasswordPage
                user={user}
                onChanged={(next) => {
                    useAuthStore.getState().setUser(next);
                    void enterApp();
                }}
                onSignOut={() => { void signOut().then(() => location.reload()); }}
            />
        </Frame>,
    );
}

async function boot() {
    // 分享页是发给没有账号的人的，先于登录态判断；它只需要公开分享接口。
    const share = /^\/s\/([A-Za-z0-9_-]{1,64})\/?$/.exec(location.pathname);
    if (share) {
        const { default: SharePage } = await import("@infinite-canvas/workbench/pages/share");
        reactRoot.render(<Frame><SharePage token={share[1]} /></Frame>);
        return;
    }
    // 条款与隐私页同样不需要登录，登录页底部会链到这里。
    const legal = /^\/(terms|privacy)\/?$/.exec(location.pathname);
    if (legal) {
        const { default: LegalPage } = await import("@infinite-canvas/workbench/pages/legal");
        reactRoot.render(<Frame><LegalPage kind={legal[1] as "terms" | "privacy"} /></Frame>);
        return;
    }
    const session = await fetchMe();
    if (session.status === "signed-out") {
        showLanding();
        return;
    }
    if (session.status === "unavailable") {
        showFailure("无法连接到服务，请稍后重试。");
        return;
    }
    // 登录态来自服务端 cookie，界面顶栏只需要一份用户名与角色。
    if (session.status === "signed-in") {
        useAuthStore.getState().setUser(session.user);
        if (session.user.mustChangePassword) { showSetPassword(session.user); return; }
    }
    await enterApp();
}

void boot();
