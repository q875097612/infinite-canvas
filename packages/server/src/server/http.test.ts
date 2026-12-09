import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";

import { createCanvasHttpApp } from "./http.js";
import { CanvasSession } from "../canvas/session.js";

async function serve(t: TestContext, options: Parameters<typeof createCanvasHttpApp>[2]) {
    const app = createCanvasHttpApp({ url: "" }, new CanvasSession(), options);
    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
    return base;
}

test("mountExtra 的路由注册在 404 兜底之前", async (t) => {
    const base = await serve(t, { mountExtra: (app) => { app.get("/api/probe", (_req, res) => { res.json({ ok: true }); }); } });
    const probe = await fetch(`${base}/api/probe`);
    assert.equal(probe.status, 200);
    assert.deepEqual(await probe.json(), { ok: true });
    // 兜底仍然生效
    assert.equal((await fetch(`${base}/api/missing`)).status, 404);
});

test("不传 mountExtra 时行为和以前一致", async (t) => {
    const base = await serve(t, undefined);
    assert.equal((await fetch(`${base}/api/probe`)).status, 404);
});
