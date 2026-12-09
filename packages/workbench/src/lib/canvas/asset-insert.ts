import { commitHostTransaction } from "@workbench/lib/canvas/host-transaction";
import { nanoid } from "nanoid";
import type { CanvasAssetInput, CanvasSnapshot, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { canvasInsertAsset, commands, nodeOpenPanel } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { createCanvasNode } from "./canvas-node-factory";
import { fitNodeSize } from "./canvas-node-size";
import type { CanvasSession } from "./canvas-session";

export function registerCanvasAssetInsert(session: CanvasSession) {
    const contribution: PluginCommand<{ asset: CanvasAssetInput; position?: Position; referenceTo?: string }, CanvasSnapshot> = {
        command: canvasInsertAsset,
        title: "插入素材",
        run: async ({ asset, position, referenceTo }, context) => {
            context.signal.throwIfAborted();
            if (session.signal.aborted || context.canvas?.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
            const canvas = context.canvas;
            const signal = AbortSignal.any([context.signal, session.signal]);
            const target = referenceTo === undefined ? undefined : canvas.getNodes().find((item) => item.id === referenceTo);
            if (referenceTo !== undefined && !target) throw new PluginError("PLUGIN_NOT_FOUND");
            // 作为参考图插入时先按目标节点左侧定位，尺寸算完再修正。
            const anchor = position ?? target?.position ?? { x: 0, y: 0 };
            let node: CanvasNodeData;
            if (asset.kind === "text") {
                node = {
                    ...createCanvasNode(CanvasNodeType.Text, anchor, { content: asset.content, status: "success" }),
                    title: asset.title || asset.content.slice(0, 32) || "Assistant Text",
                };
            } else {
                const size = asset.kind === "image" ? fitNodeSize(asset.width, asset.height)
                    : asset.kind === "audio" ? { width: NODE_DEFAULT_SIZE[CanvasNodeType.Audio].width, height: NODE_DEFAULT_SIZE[CanvasNodeType.Audio].height }
                        : fitNodeSize(asset.width || NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, asset.height || NODE_DEFAULT_SIZE[CanvasNodeType.Video].height, 420, 420);
                node = {
                    id: nanoid(),
                    type: asset.kind === "image" ? CanvasNodeType.Image : asset.kind === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Video,
                    title: asset.kind === "image" ? asset.title.slice(0, 32) || "Generated Image" : asset.title,
                    position: { x: anchor.x - size.width / 2, y: anchor.y - size.height / 2 },
                    ...size,
                    metadata: { content: asset.url, storageKey: asset.storageKey, status: "success", naturalWidth: asset.width, naturalHeight: asset.height, bytes: asset.bytes, mimeType: asset.mimeType, ...(asset.kind === "image" ? { prompt: asset.title } : {}) },
                };
            }
            if (target) {
                // 参考图放在目标左侧，按已有的参考节点数量依次向下排开。
                const taken = canvas.getConnections().filter((edge) => edge.toNodeId === target.id).length;
                commitHostTransaction(canvas, [
                    { type: "add_node", node: { ...node, position: { x: target.position.x - node.width - 96, y: target.position.y + taken * (node.height + 32) } } },
                    { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: node.id, toNodeId: target.id } },
                ], { selection: { nodeIds: [target.id], connectionId: null } });
                signal.throwIfAborted();
                return canvas.getSnapshot();
            }
            const commit = () => commitHostTransaction(canvas, [{ type: "add_node", node }], { selection: { nodeIds: [node.id], connectionId: null } });
            commit();
            signal.throwIfAborted();
            if (asset.kind === "image") await executeCommand(nodeOpenPanel, { nodeId: node.id }, { scope: context.scope, signal, session });
            signal.throwIfAborted();
            return canvas.getSnapshot();
        },
    };
    return builtinPlugin.extensions.contribute(commands, { id: canvasInsertAsset.id, value: contribution });
}
