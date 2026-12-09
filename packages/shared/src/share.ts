import { z } from "zod";

/**
 * 公开分享的数据契约。
 *
 * 分享出去的是一份裁剪后的只读投影：只保留渲染画面需要的位置、尺寸与素材引用，
 * 不带提示词、任务绑定、插件数据等内部信息。
 */

export const shareKindSchema = z.literal("project");
export type ShareKind = z.infer<typeof shareKindSchema>;

export const sharedImageSchema = z.object({
    id: z.string(),
    storageKey: z.string().optional(),
    width: z.number(),
    height: z.number(),
    mimeType: z.string(),
});
export type SharedImage = z.infer<typeof sharedImageSchema>;

export const sharedTextSchema = z.object({ id: z.string(), content: z.string() });

export const sharedNodeSchema = z.object({
    id: z.string(),
    type: z.string(),
    title: z.string(),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
    images: z.array(sharedImageSchema).optional(),
    texts: z.array(sharedTextSchema).optional(),
    /** 文本节点的当前内容。 */
    content: z.string().optional(),
    mediaKind: z.enum(["image", "video", "audio"]).optional(),
    /** 视频 / 音频的素材键（media 集合）。 */
    storageKey: z.string().optional(),
    mimeType: z.string().optional(),
    groupId: z.string().optional(),
});
export type SharedNode = z.infer<typeof sharedNodeSchema>;

export const sharedProjectSchema = z.object({
    title: z.string(),
    updatedAt: z.string(),
    nodes: z.array(sharedNodeSchema),
    connections: z.array(z.object({ id: z.string(), fromNodeId: z.string(), toNodeId: z.string() })),
});
export type SharedProject = z.infer<typeof sharedProjectSchema>;

/** 分享者看到的链接状态；公开访问只拿到 `sharedProjectSchema` 与是否需要验证码。 */
export const shareSummarySchema = z.object({
    token: z.string(),
    title: z.string(),
    hasPasscode: z.boolean(),
    createdAt: z.string(),
    expiresAt: z.string().nullable(),
    views: z.number(),
});
export type ShareSummary = z.infer<typeof shareSummarySchema>;

export function shareUrl(token: string): string {
    return `/s/${token}`;
}

/** 有效期选项：null 表示永久。 */
export const shareExpirySchema = z.enum(["1d", "7d", "30d"]);
export type ShareExpiry = z.infer<typeof shareExpirySchema>;

export function shareExpiryDate(value: ShareExpiry | null | undefined, now = Date.now()): string | null {
    if (!value) return null;
    const days = value === "1d" ? 1 : value === "7d" ? 7 : 30;
    return new Date(now + days * 24 * 60 * 60 * 1000).toISOString();
}
