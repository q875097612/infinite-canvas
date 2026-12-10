import assert from "node:assert/strict";
import test from "node:test";

import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { dedupeChannels } from "../src/lib/channel-dedupe";

const channel = (id: string, name: string, source?: "system"): ModelChannel => ({ id, name, baseUrl: "", groups: [], ...(source ? { source } : {}) });

test("同 id 只保留一条，系统渠道覆盖用户渠道", () => {
    const result = dedupeChannels([channel("a", "newapi"), channel("a", "newapi", "system")]);
    assert.equal(result.length, 1);
    assert.equal(result[0].source, "system");
});

test("不同 id 的同名渠道都保留（用户可以自己建同名渠道）", () => {
    const result = dedupeChannels([channel("a", "newapi"), channel("b", "newapi", "system")]);
    assert.deepEqual(result.map((item) => item.id), ["a", "b"]);
});

test("重复的用户渠道只留第一条，顺序不变", () => {
    const result = dedupeChannels([channel("a", "渠道 2"), channel("b", "渠道 2"), channel("a", "渠道 2")]);
    assert.deepEqual(result.map((item) => item.id), ["a", "b"]);
});
