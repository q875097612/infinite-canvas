import assert from "node:assert/strict";
import test from "node:test";

import { createSessionToken, hashPassword, hashPasswordAsync, readCookie, sessionCookie, verifyPassword, verifyPasswordAsync, verifySessionToken } from "./auth.js";

test("密码哈希可以往返校验，错误密码不通过", async () => {
    const stored = hashPassword("correct-horse-1");
    assert.equal(verifyPassword("correct-horse-1", stored), true);
    assert.equal(verifyPassword("correct-horse-2", stored), false);
    // 同一密码两次哈希的盐不同，不能靠比对字符串判断
    assert.notEqual(hashPassword("correct-horse-1"), stored);
});

test("异步哈希与同步校验互通（登录路径不会因为实现不同而失败）", async () => {
    const stored = await hashPasswordAsync("correct-horse-1");
    assert.equal(verifyPassword("correct-horse-1", stored), true);
    assert.equal(await verifyPasswordAsync("correct-horse-1", stored), true);
    assert.equal(await verifyPasswordAsync("wrong", stored), false);
    for (const broken of ["", "plain-text", "scrypt$$", "md5$salt$hash"]) assert.equal(await verifyPasswordAsync("correct-horse-1", broken), false);
});

test("会话 token 绑定用户与版本，签名被改就失效", async () => {
    const secret = "test-secret";
    const token = createSessionToken(secret, "u_1", 3, 3600);
    assert.deepEqual(verifySessionToken(token, secret), { userId: "u_1", tokenVersion: 3 });
    assert.equal(verifySessionToken(token, "another-secret"), null);
    const [id, version, expires, signature] = token.split(".");
    assert.equal(verifySessionToken(`${id}.${version}.${expires}.x${signature}`, secret), null);
    assert.equal(verifySessionToken(`${id}.4.${expires}.${signature}`, secret), null);
    assert.equal(verifySessionToken(undefined, secret), null);
    assert.equal(verifySessionToken("garbage", secret), null);
});

test("过期 token 直接拒绝", () => {
    const secret = "test-secret";
    const expired = createSessionToken(secret, "u_1", 1, -1);
    assert.equal(verifySessionToken(expired, secret), null);
});

test("cookie 解析只取同名项，并正确解码特殊字符", () => {
    const header = "theme=dark; ic_session=a%2Eb%2Fc; other=1";
    assert.equal(readCookie(header, "ic_session"), "a.b/c");
    assert.equal(readCookie(header, "theme"), "dark");
    assert.equal(readCookie(header, "missing"), undefined);
    assert.equal(readCookie(undefined, "ic_session"), undefined);
    assert.equal(readCookie("broken; ic_session", "ic_session"), undefined);
});

test("会话 cookie 默认 HttpOnly + SameSite，可选 Secure", () => {
    const plain = sessionCookie("token", 60, false);
    assert.match(plain, /^ic_session=token; Path=\/; HttpOnly; SameSite=Lax; Max-Age=60$/);
    assert.match(sessionCookie("token", 60, true), /; Secure$/);
});
