import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowRight, Loader2, Lock, Minus, Plus, RotateCcw, X } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { SharedNode, SharedProject } from "@infinite-canvas/shared/share";

import { fetchPublicShare, fetchSharedProject, sharedAssetUrl, unlockShare, type SharePublicMeta } from "@workbench/services/api/shares";

type View = { x: number; y: number; scale: number };
type Bounds = { minX: number; minY: number; width: number; height: number };

const MIN_SCALE = 0.1;
const MAX_SCALE = 4;

function contentBounds(nodes: SharedNode[]): Bounds | null {
    if (!nodes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of nodes) {
        minX = Math.min(minX, node.x);
        minY = Math.min(minY, node.y);
        maxX = Math.max(maxX, node.x + node.width);
        maxY = Math.max(maxY, node.y + node.height);
    }
    return { minX, minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function fitView(nodes: SharedNode[], width: number, height: number): View | null {
    const bounds = contentBounds(nodes);
    if (!bounds || width <= 0 || height <= 0) return null;
    const padding = 64;
    const scale = Math.min(1, (width - padding * 2) / bounds.width, (height - padding * 2) / bounds.height);
    if (!Number.isFinite(scale) || scale <= 0) return null;
    return {
        scale,
        x: (width - bounds.width * scale) / 2 - bounds.minX * scale,
        y: (height - bounds.height * scale) / 2 - bounds.minY * scale,
    };
}

export default function SharePage({ token }: { token: string }) {
    const [meta, setMeta] = useState<SharePublicMeta | null>(null);
    const [metaError, setMetaError] = useState<"missing" | "failed" | null>(null);
    const [project, setProject] = useState<SharedProject | null>(null);
    const [contentError, setContentError] = useState(false);

    useEffect(() => {
        let alive = true;
        fetchPublicShare(token)
            .then((value) => { if (alive) setMeta(value); })
            .catch((error: unknown) => { if (alive) setMetaError((error as { code?: string }).code === "SHARE_NOT_FOUND" ? "missing" : "failed"); });
        return () => { alive = false; };
    }, [token]);

    const loadContent = useCallback(async () => {
        try {
            const value = await fetchSharedProject(token);
            setProject(value);
            setContentError(false);
        } catch {
            setContentError(true);
        }
    }, [token]);

    useEffect(() => {
        if (meta?.unlocked) void loadContent();
    }, [meta?.unlocked, loadContent]);

    return <main className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4 sm:px-5">
            <a href="/" className="flex shrink-0 items-center gap-2 text-sm font-semibold">
                <span aria-hidden className="size-5 bg-stone-950 dark:bg-stone-100" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />
                无限画布
            </a>
            <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{project?.title ?? meta?.title ?? ""}</span>
            <Button asChild size="sm" variant="outline">
                <a href="/">开始创作<ArrowRight aria-hidden /></a>
            </Button>
        </header>

        {metaError === "missing" || metaError === "failed" ? <Centered>
            <p className="text-sm text-muted-foreground">{metaError === "missing" ? "链接不存在或已失效。" : "暂时无法打开这个链接，请稍后重试。"}</p>
            <a href="/" className="text-sm font-medium underline-offset-4 hover:underline">前往无限画布</a>
        </Centered>
            : !meta ? <Centered><Loader2 aria-hidden className="size-4 animate-spin text-muted-foreground" /></Centered>
                : meta.hasPasscode && !meta.unlocked ? <PasscodeGate token={token} onUnlocked={() => setMeta({ ...meta, unlocked: true })} />
                    : contentError ? <Centered><p className="text-sm text-muted-foreground">内容暂时无法加载。</p></Centered>
                        : !project ? <Centered><Loader2 aria-hidden className="size-4 animate-spin text-muted-foreground" /></Centered>
                            : <SharedCanvas token={token} project={project} />}
    </main>;
}

function Centered({ children }: { children: ReactNode }) {
    return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">{children}</div>;
}

function PasscodeGate({ token, onUnlocked }: { token: string; onUnlocked: () => void }) {
    const [value, setValue] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (busy || !/^\d{4,6}$/.test(value)) return;
        setBusy(true);
        setError(null);
        try {
            await unlockShare(token, value);
            onUnlocked();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "密码不正确。");
        } finally {
            setBusy(false);
        }
    };

    return <Centered>
        <div className="flex size-11 items-center justify-center rounded-full bg-foreground/[0.06]">
            <Lock aria-hidden className="size-5 text-muted-foreground" />
        </div>
        <form onSubmit={submit} className="w-full max-w-xs space-y-3">
            <Input
                autoFocus
                value={value}
                onChange={(event) => setValue(event.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="off"
                aria-label="访问密码"
                placeholder="4–6 位数字"
                className="h-10 text-center font-mono text-base tracking-[0.4em] placeholder:font-sans placeholder:tracking-normal placeholder:text-sm"
            />
            {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
            <Button type="submit" className="w-full" disabled={busy || !/^\d{4,6}$/.test(value)}>
                {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
                查看
            </Button>
        </form>
    </Centered>;
}

function SharedCanvas({ token, project }: { token: string; project: SharedProject }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
    const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
    const drag = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
    const lastMoved = useRef(false);
    const sizeRef = useRef({ width: 0, height: 0 });
    const fittedRef = useRef(false);
    const viewRef = useRef(view);
    viewRef.current = view;

    const fit = useCallback(() => {
        const { width, height } = sizeRef.current;
        const next = fitView(project.nodes, width, height);
        if (next) setView(next);
    }, [project.nodes]);

    useLayoutEffect(() => {
        const element = containerRef.current;
        if (!element) return;
        const observer = new ResizeObserver(() => {
            sizeRef.current = { width: element.clientWidth, height: element.clientHeight };
            if (!fittedRef.current) {
                fittedRef.current = true;
                fit();
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [fit]);

    // 滚轮缩放需要 preventDefault 阻止页面滚动，React 的 wheel 监听是 passive 的，这里自己挂原生监听。
    useLayoutEffect(() => {
        const element = containerRef.current;
        if (!element) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const rect = element.getBoundingClientRect();
            const px = event.clientX - rect.left, py = event.clientY - rect.top;
            const current = viewRef.current;
            const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * Math.exp(-event.deltaY * 0.0015)));
            const ratio = next / current.scale;
            setView({ scale: next, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio });
        };
        element.addEventListener("wheel", onWheel, { passive: false });
        return () => element.removeEventListener("wheel", onWheel);
    }, []);

    const zoom = (factor: number) => {
        const { width, height } = sizeRef.current;
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
        const centerX = width / 2, centerY = height / 2;
        const ratio = next / view.scale;
        setView({ scale: next, x: centerX - (centerX - view.x) * ratio, y: centerY - (centerY - view.y) * ratio });
    };

    const onPointerDown = (event: ReactPointerEvent) => {
        if (event.button !== 0) return;
        drag.current = { x: event.clientX, y: event.clientY, startX: viewRef.current.x, startY: viewRef.current.y };
        lastMoved.current = false;
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: ReactPointerEvent) => {
        const current = drag.current;
        if (!current) return;
        const dx = event.clientX - current.x, dy = event.clientY - current.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) lastMoved.current = true;
        setView({ ...viewRef.current, x: current.startX + dx, y: current.startY + dy });
    };
    const onPointerUp = () => { drag.current = null; };

    return <div className="relative min-h-0 flex-1">
        <div
            ref={containerRef}
            className="absolute inset-0 cursor-grab touch-none overflow-hidden bg-[radial-gradient(#e7e5e4_1px,transparent_1px)] [background-size:20px_20px] active:cursor-grabbing dark:bg-[radial-gradient(rgba(245,245,244,.12)_1px,transparent_1px)]"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={fit}
        >
            <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
                {project.nodes.map((node) => <SharedNodeView
                    key={node.id}
                    token={token}
                    node={node}
                    onPreview={(url, title) => {
                        if (lastMoved.current) { lastMoved.current = false; return; }
                        setPreview({ url, title });
                    }}
                />)}
            </div>
        </div>

        <div className="absolute bottom-5 right-5 flex items-center gap-1 rounded-full border border-border bg-background/90 p-1 shadow-sm backdrop-blur">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="缩小" onClick={() => zoom(1 / 1.25)}><Minus aria-hidden /></Button>
            <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">{Math.round(view.scale * 100)}%</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="放大" onClick={() => zoom(1.25)}><Plus aria-hidden /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="适应窗口" onClick={fit}><RotateCcw aria-hidden /></Button>
        </div>

        {preview ? <div role="dialog" aria-label={preview.title} className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/90 p-6" onClick={() => setPreview(null)}>
            <button type="button" aria-label="关闭" className="absolute right-5 top-5 grid size-9 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20" onClick={() => setPreview(null)}><X aria-hidden className="size-4" /></button>
            <img src={preview.url} alt={preview.title} className="max-h-full max-w-full rounded bg-white object-contain" />
        </div> : null}
    </div>;
}

function SharedNodeView({ token, node, onPreview }: { token: string; node: SharedNode; onPreview: (url: string, title: string) => void }) {
    const style = { left: node.x, top: node.y, width: node.width, height: node.height };
    if (node.type === "group") {
        return <div className="absolute rounded-xl border border-dashed border-stone-400/60" style={style}>
            {node.title ? <span className="absolute -top-5 left-1 text-xs text-stone-500">{node.title}</span> : null}
        </div>;
    }
    const images = (node.images ?? []).filter((image) => image.storageKey);
    if (images.length) {
        // 批量生成的节点会有多张图，按方阵铺开，点哪张看哪张。
        const columns = images.length > 1 ? Math.ceil(Math.sqrt(images.length)) : 1;
        return <div className="absolute grid overflow-hidden rounded-lg" style={{ ...style, gap: images.length > 1 ? 2 : 0, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {images.map((image) => {
                const url = sharedAssetUrl(token, "images", image.storageKey!);
                return <img key={image.id} src={url} alt={node.title} loading="lazy" draggable={false} className="size-full cursor-zoom-in bg-white object-contain" onClick={() => onPreview(url, node.title)} />;
            })}
        </div>;
    }
    if (node.type === "video" && node.storageKey) {
        return <div className="absolute overflow-hidden rounded-lg bg-black shadow-[0_1px_3px_rgba(0,0,0,.12)]" style={style}>
            <video src={sharedAssetUrl(token, "media", node.storageKey)} controls playsInline preload="metadata" className="size-full object-contain" />
        </div>;
    }
    if (node.type === "audio" && node.storageKey) {
        return <div className="absolute flex flex-col justify-center gap-2 rounded-lg border border-border bg-background p-3" style={style}>
            {node.title ? <p className="truncate text-xs text-muted-foreground">{node.title}</p> : null}
            <audio src={sharedAssetUrl(token, "media", node.storageKey)} controls preload="metadata" className="w-full" />
        </div>;
    }
    const text = node.texts?.[0]?.content ?? node.content;
    if (text) {
        return <div className="absolute overflow-hidden rounded-lg border border-stone-200 bg-white px-4 py-3 text-stone-900 shadow-[0_1px_3px_rgba(0,0,0,.08)]" style={style}>
            <p className="whitespace-pre-wrap text-[15px] leading-6">{text}</p>
        </div>;
    }
    return null;
}
