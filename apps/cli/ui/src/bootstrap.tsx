import React from "react";
import type { Root } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";

import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";

import { router } from "./router";

import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import { navigationTools } from "./navigation";

/**
 * 挂到调用方给的 root 上。登录页与主应用共用同一个 React root，
 * 登录成功后直接替换整棵树，不再整页刷新（省掉一次 HTML/JS 重新加载）。
 */
export function mountApp(root: Root) {
    document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

    root.render(
        <React.StrictMode>
            <NavigationContext.Provider value={navigationTools}>
                <AppProviders>
                    <RouterProvider router={router} />
                </AppProviders>
            </NavigationContext.Provider>
        </React.StrictMode>,
    );
}
