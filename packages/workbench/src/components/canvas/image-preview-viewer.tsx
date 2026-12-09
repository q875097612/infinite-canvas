import { Download, Maximize2, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const MIN_SCALE = 0.05;
const MAX_SCALE = 12;
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg" };

/**
 * 图片详情查看器：滚轮缩放（以光标为中心）、按住拖动、双击在「适应窗口 / 100%」间切换，
 * 并提供缩放按钮与下载。图片以中心为原点做 transform，容器尺寸变化时重新适应。
 */
export function ImagePreviewViewer({ url, title }: { url?: string; title: string }) {
    const frame = useRef<HTMLDivElement>(null);
    const [box, setBox] = useState({ width: 0, height: 0 });
    const [natural, setNatural] = useState({ width: 0, height: 0 });
    const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
    const [fitScale, setFitScale] = useState(1);
    const [dragging, setDragging] = useState(false);
    const drag = useRef<{ pointX: number; pointY: number; originX: number; originY: number } | null>(null);

    const applyFit = useCallback((target?: { width: number; height: number }) => {
        const width = target?.width ?? box.width;
        const height = target?.height ?? box.height;
        if (!natural.width || !natural.height || !width || !height) return;
        const next = Math.min(width / natural.width, height / natural.height, 1);
        setFitScale(next);
        setView({ scale: next, x: 0, y: 0 });
    }, [box.height, box.width, natural.height, natural.width]);

    useLayoutEffect(() => {
        const element = frame.current;
        if (!element) return;
        const observer = new ResizeObserver(() => {
            const next = { width: element.clientWidth, height: element.clientHeight };
            setBox(next);
            applyFit(next);
        });
        observer.observe(element);
        setBox({ width: element.clientWidth, height: element.clientHeight });
        return () => observer.disconnect();
    }, [applyFit]);

    const zoomAt = (factor: number, point: { x: number; y: number }) => {
        setView((current) => {
            const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor));
            const ratio = scale / current.scale;
            return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
        });
    };

    const zoomCenter = (factor: number) => {
        if (factor === 1) return setView({ scale: 1, x: 0, y: 0 });
        zoomAt(factor, { x: 0, y: 0 });
    };

    const pointOf = (event: { clientX: number; clientY: number }) => {
        const rect = frame.current?.getBoundingClientRect();
        if (!rect) return { x: 0, y: 0 };
        return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
    };

    const download = async () => {
        if (!url) return;
        const response = await fetch(url);
        const blob = await response.blob();
        const href = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = href;
        link.download = `${title || "image"}.${EXTENSIONS[blob.type] ?? "png"}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
    };

    const tool = "grid size-8 place-items-center rounded-md text-current/80 transition hover:bg-white/10 hover:text-current disabled:opacity-40";
    return (
        <div className="space-y-2">
            <div
                ref={frame}
                className="relative h-[72vh] w-[min(1100px,calc(100vw-96px))] cursor-grab touch-none select-none overflow-hidden rounded-lg bg-black/40 active:cursor-grabbing"
                onWheel={(event) => {
                    event.preventDefault();
                    zoomAt(Math.exp(-event.deltaY * 0.0015), pointOf(event));
                }}
                onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = { pointX: event.clientX, pointY: event.clientY, originX: view.x, originY: view.y };
                    setDragging(true);
                }}
                onPointerMove={(event) => {
                    if (!drag.current) return;
                    setView((current) => ({ ...current, x: drag.current!.originX + event.clientX - drag.current!.pointX, y: drag.current!.originY + event.clientY - drag.current!.pointY }));
                }}
                onPointerUp={(event) => {
                    if (drag.current) event.currentTarget.releasePointerCapture(event.pointerId);
                    drag.current = null;
                    setDragging(false);
                }}
                onPointerCancel={() => { drag.current = null; setDragging(false); }}
                onDoubleClick={(event) => {
                    const point = pointOf(event);
                    setView((current) => {
                        const isFit = Math.abs(current.scale - fitScale) < 0.001;
                        const scale = isFit ? 1 : fitScale;
                        if (isFit) {
                            const ratio = scale / current.scale;
                            return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
                        }
                        return { scale, x: 0, y: 0 };
                    });
                }}
            >
                {url ? (
                    <img
                        src={url}
                        alt={title}
                        draggable={false}
                        onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                        className="absolute left-1/2 top-1/2 max-w-none select-none"
                        style={{ transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px)) scale(${view.scale})`, transition: dragging ? "none" : "transform 80ms linear" }}
                    />
                ) : (
                    <span className="absolute inset-0 grid place-items-center text-sm text-white/70">正在读取图片…</span>
                )}

                <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg bg-black/60 px-1.5 py-1 text-white backdrop-blur">
                    <button type="button" className={tool} aria-label="缩小" title="缩小" onClick={() => zoomCenter(1 / 1.25)}><Minus className="size-4" /></button>
                    <span className="min-w-12 text-center text-xs tabular-nums">{Math.round(view.scale * 100)}%</span>
                    <button type="button" className={tool} aria-label="放大" title="放大" onClick={() => zoomCenter(1.25)}><Plus className="size-4" /></button>
                    <span className="mx-1 h-5 w-px bg-white/20" />
                    <button type="button" className={tool} aria-label="原始大小" title="原始大小（100%）" onClick={() => zoomCenter(1)}>1:1</button>
                    <button type="button" className={tool} aria-label="适应窗口" title="适应窗口" onClick={() => applyFit()}><Maximize2 className="size-4" /></button>
                    <span className="mx-1 h-5 w-px bg-white/20" />
                    <button type="button" className={tool} aria-label="下载原图" title="下载原图" onClick={() => void download().catch(() => undefined)}><Download className="size-4" /></button>
                </div>
            </div>
            <p className="text-xs opacity-60">滚轮缩放 · 拖动移位 · 双击切换 100%／适应窗口</p>
        </div>
    );
}
