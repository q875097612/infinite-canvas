/**
 * 进程内滑动窗口限流。分享是公网可访问的匿名入口，
 * 验证码与内容读取都必须有频率上限，否则一个链接就能被暴力尝试或反复拉取。
 */
export function createRateLimiter(options: { limit: number; windowMs: number; maxKeys?: number }) {
    const hits = new Map<string, number[]>();
    const maxKeys = options.maxKeys ?? 20_000;

    const sweep = (now: number) => {
        for (const [key, times] of hits) {
            const alive = times.filter((time) => now - time < options.windowMs);
            if (alive.length === 0) hits.delete(key);
            else hits.set(key, alive);
        }
    };

    /** 返回 true 表示这一轮还可以继续。 */
    return (key: string, now = Date.now()): boolean => {
        const times = (hits.get(key) ?? []).filter((time) => now - time < options.windowMs);
        if (times.length >= options.limit) {
            hits.set(key, times);
            return false;
        }
        times.push(now);
        hits.set(key, times);
        // 分享链接被大量扫描时会累积很多 key，超阈值就整体清理一次。
        if (hits.size > maxKeys) sweep(now);
        return true;
    };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
