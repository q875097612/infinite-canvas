import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "motion/react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { PluginLayoutProps } from "@infinite-canvas/plugin-sdk";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { SidebarHistory } from "@workbench/components/layout/sidebar-history";

const SIDEBAR_MOTION_MS = 260;
const SIDEBAR_MOTION_SECONDS = SIDEBAR_MOTION_MS / 1000;
const SIDEBAR_EASE = [0.22, 1, 0.36, 1] as const;

export function AppSidebar({ items, brand, collapsed = false, onToggle }: Pick<PluginLayoutProps, "items" | "brand"> & { collapsed?: boolean; onToggle: () => void }) {
    // 收起时先让宽度动画走完再切换成图标布局，避免文字和图标提前跳位。
    const [folded, setFolded] = useState(collapsed);

    useEffect(() => {
        if (!collapsed) {
            setFolded(false);
            return;
        }
        const timer = window.setTimeout(() => setFolded(true), SIDEBAR_MOTION_MS);
        return () => window.clearTimeout(timer);
    }, [collapsed]);

    return <motion.aside
        initial={false}
        animate={{ width: collapsed ? 64 : 220 }}
        transition={{ duration: SIDEBAR_MOTION_SECONDS, ease: SIDEBAR_EASE }}
        className="flex shrink-0 flex-col overflow-hidden border-r border-border bg-foreground/[0.025]"
    >
        <div className={cn("flex h-14 shrink-0 items-center gap-2 pt-1", folded ? "justify-center" : "justify-between px-4")}>
            <div
                className={cn("min-w-0", collapsed && "[&_a]:gap-0 [&_a]:text-[0px]", folded && "grid size-8 cursor-pointer place-items-center rounded-md transition hover:bg-foreground/[0.06] [&_a]:justify-center")}
                onClickCapture={folded ? (event) => { event.preventDefault(); event.stopPropagation(); onToggle(); } : undefined}
                title={folded ? "展开侧栏" : undefined}
            >{brand}</div>
            {folded ? null : <button type="button" onClick={onToggle} aria-label="收起侧栏" title="收起侧栏" className={cn("grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground cursor-pointer transition hover:text-foreground", collapsed && "pointer-events-none opacity-0")}><PanelLeftClose className="size-4" /></button>}
        </div>
        <nav aria-label="主导航" className="shrink-0 space-y-1 px-2">
            {items.map((item) => <Link key={item.id} to={item.to} aria-current={item.active ? "page" : undefined} aria-label={folded ? item.title : undefined} title={folded ? item.title : undefined}
                className={cn("flex h-10 min-w-0 items-center overflow-hidden rounded-lg text-sm text-muted-foreground transition-colors duration-200 hover:bg-foreground/[0.045] hover:text-foreground [&>span]:min-w-0 [&>span]:truncate [&>span]:transition-opacity [&>span]:duration-150 [&_svg]:size-4",
                    folded ? "justify-center px-0" : "gap-2.5 px-3",
                    collapsed ? "[&>span]:w-0 [&>span]:opacity-0" : "[&>span]:opacity-100 [&>span]:delay-100",
                    item.active && "bg-foreground/[0.07] font-medium text-foreground")}>
                {item.label}
            </Link>)}
        </nav>
        <div className={cn("thin-scrollbar mt-1 min-h-0 w-[220px] flex-1 overflow-y-auto px-2 pb-3 transition-opacity", collapsed ? "invisible pointer-events-none opacity-0" : "visible opacity-100 duration-150 delay-100")}
            inert={collapsed} aria-hidden={collapsed || undefined}>
            <SidebarHistory />
        </div>
        {folded ? <div className="flex shrink-0 justify-center pb-3"><button type="button" onClick={onToggle} aria-label="展开侧栏" title="展开侧栏" className="grid size-8 place-items-center rounded-md text-muted-foreground cursor-pointer transition hover:text-foreground"><PanelLeftOpen className="size-4" /></button></div> : null}
    </motion.aside>;
}
