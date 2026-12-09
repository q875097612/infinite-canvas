import type { SharedImage, SharedNode, SharedProject } from "@infinite-canvas/shared/share";

type RawNode = {
    id?: unknown; type?: unknown; title?: unknown;
    position?: { x?: unknown; y?: unknown };
    width?: unknown; height?: unknown;
    metadata?: Record<string, unknown>;
};

type RawDocument = {
    title?: unknown; updatedAt?: unknown;
    nodes?: unknown; connections?: unknown;
};

const numberOr = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const stringOr = (value: unknown) => typeof value === "string" ? value : "";

function snapshotImages(metadata: Record<string, unknown>): SharedImage[] {
    const images = Array.isArray(metadata.images) ? metadata.images : [];
    const result: SharedImage[] = [];
    for (const item of images) {
        if (!item || typeof item !== "object") continue;
        const image = item as Record<string, unknown>;
        // 只保留已经落盘的成品；base64 内联与失败项公开时没有意义，也容易把整份文档撑大。
        if (image.status !== "success" || typeof image.storageKey !== "string" || !image.storageKey) continue;
        result.push({
            id: stringOr(image.id),
            storageKey: image.storageKey,
            width: numberOr(image.naturalWidth, 0),
            height: numberOr(image.naturalHeight, 0),
            mimeType: stringOr(image.mimeType),
        });
    }
    return result;
}

function snapshotTexts(value: unknown): { id: string; content: string }[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const text = item as Record<string, unknown>;
        if (text.status !== "success" || typeof text.content !== "string" || !text.content) return [];
        return [{ id: stringOr(text.id), content: text.content }];
    });
}

function snapshotNode(node: RawNode): SharedNode | null {
    if (typeof node.id !== "string" || !node.id) return null;
    const metadata = node.metadata && typeof node.metadata === "object" ? node.metadata : {};
    const type = stringOr(node.type);
    const result: SharedNode = {
        id: node.id,
        type,
        title: stringOr(node.title),
        x: numberOr(node.position?.x, 0),
        y: numberOr(node.position?.y, 0),
        width: numberOr(node.width, 0),
        height: numberOr(node.height, 0),
    };
    if (typeof metadata.groupId === "string" && metadata.groupId) result.groupId = metadata.groupId;

    const images = snapshotImages(metadata);
    if (images.length) result.images = images;
    const texts = snapshotTexts(metadata.texts);
    if (texts.length) result.texts = texts;
    if (typeof metadata.content === "string" && metadata.content && type === "text") result.content = metadata.content;

    if (type === "video" || type === "audio") {
        if (typeof metadata.storageKey === "string" && metadata.storageKey) {
            result.storageKey = metadata.storageKey;
            result.mediaKind = metadata.mediaKind === "audio" ? "audio" : "video";
            result.mimeType = stringOr(metadata.mimeType);
        }
    }
    return result;
}

/** 把画布文档裁剪成可以公开展示的只读快照；结构不合法时返回 null（按"分享内容不存在"处理）。 */
export function sharedProjectFromDocument(value: unknown): SharedProject | null {
    if (!value || typeof value !== "object") return null;
    const document = value as RawDocument;
    if (!Array.isArray(document.nodes)) return null;
    const nodes = document.nodes.flatMap((node) => {
        if (!node || typeof node !== "object") return [];
        const snapshot = snapshotNode(node as RawNode);
        return snapshot ? [snapshot] : [];
    });
    const connections = Array.isArray(document.connections) ? document.connections.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const connection = item as Record<string, unknown>;
        if (typeof connection.id !== "string" || typeof connection.fromNodeId !== "string" || typeof connection.toNodeId !== "string") return [];
        return [{ id: connection.id, fromNodeId: connection.fromNodeId, toNodeId: connection.toNodeId }];
    }) : [];
    return {
        title: stringOr(document.title) || "未命名画布",
        updatedAt: stringOr(document.updatedAt) || new Date(0).toISOString(),
        nodes,
        connections,
    };
}

/** 分享链接只能取到快照里引用过的素材，防止拿一个分享 token 遍历作者的全部文件。 */
export function sharedAssetKeys(project: SharedProject): { collection: "images" | "media"; key: string }[] {
    const result: { collection: "images" | "media"; key: string }[] = [];
    for (const node of project.nodes) {
        for (const image of node.images ?? []) if (image.storageKey) result.push({ collection: "images", key: image.storageKey });
        if (node.storageKey) result.push({ collection: "media", key: node.storageKey });
    }
    return result;
}
