import { useEffect } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { toast } from "sonner";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { channelSponsors, type ChannelSponsor } from "@workbench/constant/channel-sponsors";
import { modelCapabilityLabels } from "@workbench/constant/labels";
import { ModelIcon } from "@workbench/components/model-icon";
import { createModelChannel, createModelGroup, normalizeChannelModels, appendChannelLocally, removeChannelLocally, replaceChannelLocally, setSystemChannels, updateChannels, useConfigStore } from "@workbench/stores/use-config-store";
import { fetchSystemChannels, saveSystemChannels } from "@workbench/services/api/system-channels";
import { useAuthStore } from "@workbench/stores/use-auth-store";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ChannelEditorPanel } from "./channel-editor-panel";
import { ChannelRemoveConfirmation } from "./channel-remove-confirmation";
import styles from "./app-config-modal.module.css";
import "./config-network.css";

export function ConfigChannels({ signal }: { signal: AbortSignal }) {
    const config = useConfigStore((state) => state.config);
    const requestedSelection = useConfigStore((state) => state.configSelection);
    const channels = config.channels;
    // 系统渠道归管理员维护：普通用户只在设置里看到自己的渠道，
    // 系统渠道的模型仍然可用（config.channels 里保留），只是不在这里列出来。
    const isAdmin = useAuthStore((state) => state.user?.role === "admin");
    const ownChannels = channels.filter((channel) => channel.source !== "system");
    const systemChannels = channels.filter((channel) => channel.source === "system");
    const selectedChannel = channels.find((channel) => channel.id === requestedSelection.channelId && (isAdmin || channel.source !== "system"))
        ?? ownChannels[0]
        ?? (isAdmin ? systemChannels[0] : undefined);
    const groupId = selectedChannel?.groups.find((group) => group.id === requestedSelection.groupId)?.id ?? selectedChannel?.groups[0]?.id;
    // 只有当前渠道真正有了模型才切到分组与模型列表；名称、地址、密钥的变化都留在赞助商视图。
    const newChannel = Boolean(selectedChannel && !selectedChannel.groups.some((group) => group.models.length));
    // 系统渠道普通用户只读；管理员可以直接改，保存走管理接口。
    const readOnly = selectedChannel?.source === "system" && !isAdmin;
    const saveChannels = (next: ModelChannel[]) => {
        if (signal.aborted) return;
        void updateChannels(next).catch(() => {
            if (!signal.aborted) toast.error("渠道尚未保存，请检查连接后重新修改，或刷新后重试。", { ...workbenchMessageOptions.error, id: "channel-save" });
        });
    };
    // 合并接口里的系统渠道不带密钥；管理员需要真实密钥才能编辑与拉模型。
    useEffect(() => {
        if (!isAdmin) return;
        let alive = true;
        void fetchSystemChannels().then((list) => { if (alive) setSystemChannels(list); }).catch(() => undefined);
        return () => { alive = false; };
    }, [isAdmin]);

    const persistSystemChannels = () => {
        const channels = useConfigStore.getState().config.channels
            .filter((item) => item.source === "system")
            .map(({ source: _source, ...rest }) => rest);
        void saveSystemChannels(channels).catch(() => {
            if (!signal.aborted) toast.error("系统渠道没有保存成功，请检查数据目录权限后重试。", { ...workbenchMessageOptions.error, id: "system-channel-save" });
        });
    };
    const updateChannel = (channel: ModelChannel) => {
        const next = { ...channel, groups: channel.groups.map((group) => ({ ...group, models: normalizeChannelModels(group.models) })) };
        if (next.source === "system") {
            replaceChannelLocally(next);
            persistSystemChannels();
            return;
        }
        saveChannels(useConfigStore.getState().config.channels.map((item) => item.id === channel.id ? next : item));
    };
    const addChannel = () => {
        // 序号按已占用的名称往后顺延，避免删过渠道后出现两个「渠道 2」。
        const used = new Set(ownChannels.map((channel) => channel.name));
        let index = ownChannels.length + 1;
        while (used.has(`渠道 ${index}`)) index += 1;
        const channel = createModelChannel({ name: `渠道 ${index}` });
        saveChannels([...channels, channel]);
        useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: channel.groups[0]?.id } });
    };
    // 系统渠道只有管理员能建：先落到本地列表，再整份写回 shared/channels.json。
    const addSystemChannel = () => {
        const used = new Set(systemChannels.map((channel) => channel.name));
        let index = systemChannels.length + 1;
        while (used.has(`系统渠道 ${index}`)) index += 1;
        const channel = { ...createModelChannel({ name: `系统渠道 ${index}` }), source: "system" as const };
        appendChannelLocally(channel);
        persistSystemChannels();
        useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: channel.groups[0]?.id } });
    };
    const applySponsor = (sponsor: ChannelSponsor) => {
        if (!selectedChannel) return;
        const current = useConfigStore.getState().config.channels.find((channel) => channel.id === selectedChannel.id) ?? selectedChannel;
        updateChannel({ ...current, name: sponsor.name, baseUrl: sponsor.baseUrl });
        toast.success(`当前已切换到「${sponsor.name}」赞助商渠道`, { ...workbenchMessageOptions.success, id: "channel-sponsor" });
    };
    const addGroup = (channel: ModelChannel) => {
        const group = createModelGroup({ name: `分组 ${channel.groups.length + 1}` });
        updateChannel({ ...channel, groups: [...channel.groups, group] });
        useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: group.id } });
    };
    const deleteChannel = (id: string) => {
        const target = channels.find((channel) => channel.id === id);
        if (!target) return;
        if (target.source === "system") {
            removeChannelLocally(id);
            persistSystemChannels();
        } else {
            saveChannels(channels.filter((channel) => channel.id !== id));
        }
        if (selectedChannel?.id === id) useConfigStore.setState({ configSelection: { tab: "builtin:channels" } });
    };
    const deleteGroup = (channel: ModelChannel, id: string) => {
        const groups = channel.groups.filter((group) => group.id !== id);
        updateChannel({ ...channel, groups });
        if (selectedChannel?.id === channel.id && groupId === id) useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: groups[0]?.id } });
    };

    const chooseChannel = (id: string) => useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: id, groupId: channels.find((channel) => channel.id === id)!.groups[0]?.id } });
    const chooseGroup = (id: string) => useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: selectedChannel!.id, groupId: id } });
    return <div className={`${styles.channels} flex min-h-0 flex-1 flex-col`}>
        <div data-channel-navigation className="settings-network generation-workspace-controls shrink-0 border-b border-(--channel-line) p-3 lg:hidden">
            <div className="mb-2 flex items-center justify-between text-xs"><span>渠道</span><Button type="button" variant="ghost" size="xs" aria-label="新增渠道" className="w-6 px-0!" onClick={addChannel}><Plus aria-hidden className="size-3.5" /></Button></div>
            <div className="flex items-center gap-2">
                <Select value={selectedChannel?.id} onValueChange={chooseChannel}>
                    <SelectTrigger aria-label="选择渠道" className={styles.channelSelect}><SelectValue placeholder={ownChannels.length ? "选择渠道" : "还没有自己的渠道"} /></SelectTrigger>
                    <SelectContent>
                        <SelectGroup>
                            <SelectLabel>我的渠道</SelectLabel>
                            {ownChannels.map((channel) => <SelectItem key={channel.id} value={channel.id}>{channel.name}</SelectItem>)}
                        </SelectGroup>
                        {isAdmin && systemChannels.length ? <SelectGroup>
                            <SelectLabel>系统渠道</SelectLabel>
                            {systemChannels.map((channel) => <SelectItem key={channel.id} value={channel.id}>{channel.name}</SelectItem>)}
                        </SelectGroup> : null}
                    </SelectContent>
                </Select>
                {selectedChannel && !readOnly && <RemoveNavigationItem key={selectedChannel.id} title="删除渠道" label={`删除渠道 ${selectedChannel.name}`} question={`删除渠道「${selectedChannel.name}」及全部分组？`} onConfirm={() => deleteChannel(selectedChannel.id)} />}
            </div>
        </div>
        <div className="flex min-h-0 flex-1">
            <div data-channel-navigation className="settings-network generation-workspace-controls hidden w-44 shrink-0 flex-col border-r border-(--channel-line) lg:flex">
                <div className="flex h-14 shrink-0 items-center justify-between px-4"><h2 className="m-0 text-sm font-semibold">渠道</h2></div>
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-2 pb-3">
                    <ChannelListSection title="我的渠道" addLabel="新增渠道" empty="点 + 新建自己的渠道" channels={ownChannels}
                        selectedId={selectedChannel?.id} onSelect={chooseChannel} onDelete={deleteChannel} onAdd={addChannel} />
                    {isAdmin ? <ChannelListSection title="系统渠道" addLabel="新增系统渠道" empty="还没有系统渠道" channels={systemChannels}
                        selectedId={selectedChannel?.id} onSelect={chooseChannel} onDelete={deleteChannel} onAdd={addSystemChannel} /> : null}
                </div>
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {selectedChannel ? <div className="settings-network generation-workspace-controls shrink-0 border-b border-(--channel-line) p-4">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                        <label className="grid min-w-0 gap-1.5 text-xs font-medium">渠道名称<Input name="channel-name" autoComplete="off" className="settings-network-field text-sm! font-normal!" value={selectedChannel.name} disabled={readOnly} onChange={(event) => updateChannel({ ...selectedChannel, name: event.target.value })} /></label>
                        <label className="grid min-w-0 gap-1.5 text-xs font-medium">服务地址<Input name="channel-base-url" autoComplete="off" className="settings-network-field text-sm! font-normal!" value={selectedChannel.baseUrl} disabled={readOnly} onChange={(event) => updateChannel({ ...selectedChannel, baseUrl: event.target.value })} /></label>
                    </div>
                </div> : null}
                {!newChannel ? <div data-channel-navigation className="settings-network generation-workspace-controls shrink-0 border-b border-(--channel-line) p-3 lg:hidden">
                    <div className="mb-2 flex items-center justify-between text-xs"><span>Key 分组</span><Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label="新增分组" disabled={!selectedChannel || readOnly} onClick={() => addGroup(selectedChannel!)}><Plus aria-hidden className="size-3.5" /></Button></div>
                    <div className="flex items-center gap-2">
                        <Select value={groupId} onValueChange={chooseGroup} disabled={!selectedChannel}>
                            <SelectTrigger aria-label="选择 Key 分组" className={styles.channelSelect}><SelectValue placeholder="选择分组" /></SelectTrigger>
                            <SelectContent>{(selectedChannel?.groups ?? []).map((group) => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}</SelectContent>
                        </Select>
                        {selectedChannel && groupId && !readOnly && <RemoveNavigationItem key={groupId} title="删除分组" label="删除当前分组" question="删除此分组及其中的模型？" onConfirm={() => deleteGroup(selectedChannel, groupId)} />}
                    </div>
                </div> : null}
                <div className="flex min-h-0 flex-1">
                    {!newChannel ? <div data-channel-navigation className="settings-network generation-workspace-controls hidden w-40 shrink-0 flex-col border-r border-(--channel-line) lg:flex">
                        <div className="flex h-14 shrink-0 items-center justify-between px-4"><h2 className="m-0 text-sm font-semibold">Key 分组</h2><Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label="新增分组" title="新增分组" disabled={!selectedChannel} onClick={() => addGroup(selectedChannel!)}><Plus aria-hidden className="size-4" /></Button></div>
                        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pb-3">
                            {selectedChannel ? <>
                                {selectedChannel.groups.map((group) => <div key={group.id} className={styles.channelOption} data-active={groupId === group.id}>
                                    <button type="button" className={`${styles.channelName} cursor-pointer py-2 text-left text-sm`} aria-current={groupId === group.id} title={group.name} onClick={() => chooseGroup(group.id)}>{group.name}</button>
                                    {!readOnly ? <RemoveNavigationItem compact title="删除分组" label={`删除分组 ${group.name}`} question={`删除分组「${group.name}」及其中的模型？`} onConfirm={() => deleteGroup(selectedChannel, group.id)} /> : null}
                                </div>)}
                                {!selectedChannel.groups.length ? <p className="px-2 text-xs text-muted-foreground">点击 + 新增分组</p> : null}
                            </> : <p className="px-2 text-xs text-muted-foreground">请先选择渠道</p>}
                        </div>
                    </div> : null}
                    <div className="min-h-0 min-w-0 flex-1">
                        {selectedChannel ? readOnly ? <ReadOnlyModels channel={selectedChannel} groupId={groupId} /> : <ChannelEditorPanel key={`${selectedChannel.id}:${groupId ?? ""}`} channel={selectedChannel} groupId={groupId} onChange={updateChannel} newChannel={newChannel}
                            sponsors={newChannel ? <ChannelSponsorPicker onPick={applySponsor} /> : undefined} /> : <div className="flex h-full flex-col">
                            <h2 className="m-0 flex h-14 shrink-0 items-center border-b border-(--channel-line) px-4 text-sm font-semibold">模型</h2>
                            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                                <span>{systemChannels.length
                                    ? (isAdmin ? "还没有自己的渠道；系统渠道在左边单独维护。" : "还没有自己的渠道，系统渠道的模型可以直接在创作页选择。")
                                    : "还没有渠道，新建一个并填好服务地址和密钥就能开始生成。"}</span>
                                <Button type="button" variant="outline" size="xs" onClick={addChannel}><Plus aria-hidden className="size-3.5" />新建渠道</Button>
                            </div>
                        </div>}
                    </div>
                </div>
            </div>
        </div>
    </div>;
}

/** 左栏的一段渠道：我的渠道 / 系统渠道。管理员两段都看得到，普通用户只有前者。 */
function ChannelListSection({ title, addLabel, empty, channels, selectedId, onSelect, onDelete, onAdd }: {
    title: string; addLabel: string; empty: string; channels: ModelChannel[];
    selectedId?: string; onSelect: (id: string) => void; onDelete: (id: string) => void; onAdd: () => void;
}) {
    return <section className="flex flex-col gap-1">
        <div className="flex h-8 shrink-0 items-center justify-between px-2">
            <h3 className="m-0 text-xs font-normal text-(--channel-secondary)">{title}</h3>
            <Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label={addLabel} title={addLabel} onClick={onAdd}><Plus aria-hidden className="size-4" /></Button>
        </div>
        {channels.map((channel) => <div key={channel.id} className={styles.channelOption} data-active={selectedId === channel.id}>
            <button type="button" className={`${styles.channelName} cursor-pointer py-2 text-left text-sm font-medium`} aria-current={selectedId === channel.id} title={channel.source === "system" ? `${channel.name}（系统渠道）` : channel.name} onClick={() => onSelect(channel.id)}>
                {channel.name}
            </button>
            <RemoveNavigationItem compact title="删除渠道" label={`删除渠道 ${channel.name}`}
                question={channel.source === "system" ? `删除系统渠道「${channel.name}」？所有用户都会立即失去它。` : `删除渠道「${channel.name}」及全部分组？`}
                onConfirm={() => onDelete(channel.id)} />
        </div>)}
        {!channels.length ? <p className="m-0 px-2 pb-1 text-xs text-muted-foreground">{empty}</p> : null}
    </section>;
}

function ReadOnlyModels({ channel, groupId }: { channel: ModelChannel; groupId?: string }) {
    const group = channel.groups.find((item) => item.id === groupId) ?? channel.groups[0];
    return <div className="flex h-full flex-col">
        <h2 className="m-0 flex h-14 shrink-0 items-center gap-2 border-b border-(--channel-line) px-4 text-sm font-semibold">模型<span className="text-xs font-normal text-(--channel-secondary)">{group?.models.length ?? 0} 个</span></h2>
        <div className="thin-scrollbar grid min-h-0 flex-1 content-start gap-2 overflow-auto overscroll-contain p-4">
            {(group?.models ?? []).map((model) => <div key={model.name} className="flex items-center gap-2.5 rounded-lg border border-(--channel-line) px-3 py-2.5">
                <ModelIcon model={model.name} className="size-5" />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={model.name}>{model.name}</span>
                <span className="shrink-0 text-xs text-(--channel-secondary)">{modelCapabilityLabels[model.capability]}</span>
            </div>)}
            {!group?.models.length ? <p className="py-8 text-center text-xs text-(--channel-secondary)">暂无模型</p> : null}
        </div>
    </div>;
}

function ChannelSponsorPicker({ onPick }: { onPick: (sponsor: ChannelSponsor) => void }) {
    return <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-w-0 shrink-0 items-center justify-between gap-4">
            <h2 className="m-0 shrink-0 text-sm font-semibold">赞助商渠道</h2>
            <p className="m-0 min-w-0 truncate text-right text-xs text-(--channel-secondary)">选择后自动填写渠道名称和服务地址；也可在上方手动填写地址，填写 API Key 后拉取模型列表。</p>
        </div>
        <div className="thin-scrollbar mt-4 grid min-h-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-2">
            {channelSponsors.map((sponsor) => {
                return <div key={sponsor.id} className="flex min-w-0 items-center rounded-xl border border-(--channel-line) transition-colors hover:bg-(--settings-hover)">
                    <button type="button" onClick={() => onPick(sponsor)} className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left">
                        <span className="flex h-10 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg px-2 dark:bg-stone-200"><img src={sponsor.logo} alt="" fetchPriority="high" className="h-7 max-w-full object-contain" /></span>
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{sponsor.name}</span>
                            <span className="mt-0.5 block truncate text-xs text-(--channel-secondary)">{sponsorHost(sponsor.baseUrl)} · {sponsor.description}</span>
                        </span>
                    </button>
                    <div className="mr-3 flex shrink-0 items-center gap-2">
                        <Button type="button" variant="outline" size="xs" aria-label={`打开 ${sponsor.name} 官网`} title={`打开 ${sponsor.name} 官网`}
                            onClick={() => window.open(sponsor.website, "_blank", "noopener,noreferrer")}>
                            <ExternalLink aria-hidden className="size-3" />官网
                        </Button>
                        <Button type="button" size="xs" onClick={() => onPick(sponsor)}>使用</Button>
                    </div>
                </div>;
            })}
        </div>
    </div>;
}

function sponsorHost(baseUrl: string) {
    try {
        return new URL(baseUrl).host;
    } catch {
        return baseUrl;
    }
}

function RemoveNavigationItem({ title, label, question, compact, onConfirm }: { title: string; label: string; question: string; compact?: boolean; onConfirm: () => void }) {
    return <ChannelRemoveConfirmation question={question} onConfirm={onConfirm}>
        <Button type="button" variant="ghost" size={compact ? "xs" : "default"} aria-label={label} title={title}
            className={`${styles.channelDelete} ${compact ? "w-6" : "w-8"} px-0!`}><Trash2 aria-hidden className={compact ? "size-3.5" : "size-4"} /></Button>
    </ChannelRemoveConfirmation>;
}
