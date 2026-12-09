import assert from "node:assert/strict";
import test from "node:test";

import { sharedAssetKeys, sharedProjectFromDocument } from "./project-snapshot.js";

const document = {
    schemaVersion: 1, id: "p_1", title: "海报", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
    nodes: [
        {
            id: "n_image", type: "image", title: "主图", position: { x: 10, y: 20 }, width: 300, height: 400,
            metadata: {
                prompt: "一只猫", composerContent: "内部草稿", tasks: [{ taskId: "t_1", projectId: "p_1", nodeId: "n_image", sourceId: "s_1" }],
                images: [
                    { id: "i_1", status: "success", storageKey: "image:aaa", naturalWidth: 1024, naturalHeight: 1024, bytes: 100, mimeType: "image/png", content: "data:image/png;base64,AAAA" },
                    { id: "i_2", status: "loading", storageKey: "image:bbb", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "image/png", content: "" },
                ],
            },
        },
        {
            id: "n_text", type: "text", title: "文案", position: { x: 400, y: 20 }, width: 200, height: 100,
            metadata: { content: "今天的天气", prompt: "写一句话", texts: [{ id: "t_ok", status: "success", content: "今天的天气" }, { id: "t_wait", status: "loading", content: "生成中" }] },
        },
        {
            id: "n_video", type: "video", title: "片段", position: { x: 0, y: 500 }, width: 640, height: 360,
            metadata: { storageKey: "video:ccc", mimeType: "video/mp4", mediaKind: "video", prompt: "内部提示" },
        },
        { id: "n_group", type: "group", title: "分组", position: { x: -10, y: -10 }, width: 800, height: 900, metadata: {} },
    ],
    connections: [{ id: "c_1", fromNodeId: "n_image", toNodeId: "n_text" }, { id: "bad" }],
};

test("快照只保留渲染需要的字段", () => {
    const shared = sharedProjectFromDocument(document)!;
    assert.equal(shared.title, "海报");
    assert.equal(shared.nodes.length, 4);
    const image = shared.nodes.find((node) => node.id === "n_image")!;
    assert.deepEqual(image.images, [{ id: "i_1", storageKey: "image:aaa", width: 1024, height: 1024, mimeType: "image/png" }]);
    assert.equal("prompt" in image, false);
    assert.equal(JSON.stringify(shared).includes("一只猫"), false);
    assert.equal(JSON.stringify(shared).includes("t_1"), false);
});

test("文本节点保留内容，未完成的不带出去", () => {
    const shared = sharedProjectFromDocument(document)!;
    const text = shared.nodes.find((node) => node.id === "n_text")!;
    assert.equal(text.content, "今天的天气");
    assert.deepEqual(text.texts, [{ id: "t_ok", content: "今天的天气" }]);
    assert.equal(JSON.stringify(shared).includes("生成中"), false);
});

test("视频节点保留素材键与媒体类型", () => {
    const shared = sharedProjectFromDocument(document)!;
    const video = shared.nodes.find((node) => node.id === "n_video")!;
    assert.equal(video.storageKey, "video:ccc");
    assert.equal(video.mediaKind, "video");
    assert.equal(video.mimeType, "video/mp4");
});

test("非法连接被丢掉，文档结构不对时返回 null", () => {
    const shared = sharedProjectFromDocument(document)!;
    assert.deepEqual(shared.connections, [{ id: "c_1", fromNodeId: "n_image", toNodeId: "n_text" }]);
    assert.equal(sharedProjectFromDocument(null), null);
    assert.equal(sharedProjectFromDocument({ nodes: "nope" }), null);
});

test("素材白名单只包含快照里引用过的键", () => {
    const shared = sharedProjectFromDocument(document)!;
    const keys = sharedAssetKeys(shared);
    assert.deepEqual(keys, [{ collection: "images", key: "image:aaa" }, { collection: "media", key: "video:ccc" }]);
});
