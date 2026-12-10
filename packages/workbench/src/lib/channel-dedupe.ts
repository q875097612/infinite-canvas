import type { ModelChannel } from "@infinite-canvas/shared/channels";

/**
 * 同一个 id 只留一条：系统渠道优先。
 *
 * 迁移时系统渠道是从旧的私有渠道复制来的，旧记录里可能还留着同 id 的副本。
 * 两条 id 相同会让 React 复用同一个 key、选中状态一起亮，
 * 也容易把系统渠道当成自有渠道（不扣积分）。
 */
export function dedupeChannels(list: ModelChannel[]): ModelChannel[] {
    const byId = new Map<string, ModelChannel>();
    for (const channel of list) {
        const existing = byId.get(channel.id);
        if (!existing || channel.source === "system") byId.set(channel.id, channel);
    }
    return [...byId.values()];
}
