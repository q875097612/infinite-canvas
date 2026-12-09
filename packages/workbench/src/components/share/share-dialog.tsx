import { useEffect, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import type { ShareExpiry, ShareSummary } from "@infinite-canvas/shared/share";

import { useCopyText } from "@workbench/hooks/use-copy-text";
import { fetchShare, revokeShare, saveShare } from "@workbench/services/api/shares";
import { useShareDialogStore } from "@workbench/stores/use-share-dialog-store";

type ExpiryChoice = "permanent" | ShareExpiry;
const DAY = 24 * 60 * 60 * 1000;

const EXPIRY_OPTIONS: { value: ExpiryChoice; label: string }[] = [
    { value: "permanent", label: "永久有效" },
    { value: "1d", label: "1 天" },
    { value: "7d", label: "7 天" },
    { value: "30d", label: "30 天" },
];

function expiryChoice(share: ShareSummary | null): ExpiryChoice {
    if (!share?.expiresAt) return "permanent";
    const remaining = new Date(share.expiresAt).getTime() - Date.now();
    if (remaining > 20 * DAY) return "30d";
    if (remaining > 4 * DAY) return "7d";
    return "1d";
}

function expiryLabel(share: ShareSummary): string {
    if (!share.expiresAt) return "永久有效";
    return `有效期至 ${new Date(share.expiresAt).toLocaleDateString("zh-CN")}`;
}

/** 画布分享：一个项目一条链接，密码与有效期可以随时改，链接本身不变。 */
export function ShareDialog() {
    const projectId = useShareDialogStore((state) => state.projectId);
    const close = useShareDialogStore((state) => state.close);
    const copyText = useCopyText();

    const [share, setShare] = useState<ShareSummary | null>(null);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);
    const [passcodeOn, setPasscodeOn] = useState(false);
    const [passcode, setPasscode] = useState("");
    const [expiry, setExpiry] = useState<ExpiryChoice>("permanent");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirmStop, setConfirmStop] = useState(false);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!projectId) return;
        let alive = true;
        setLoading(true);
        setFailed(false);
        setError(null);
        setShare(null);
        setPasscodeOn(false);
        setPasscode("");
        setExpiry("permanent");
        setConfirmStop(false);
        fetchShare(projectId)
            .then((found) => {
                if (!alive) return;
                setShare(found);
                setPasscodeOn(Boolean(found?.hasPasscode));
                setExpiry(expiryChoice(found));
            })
            .catch(() => { if (alive) setFailed(true); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [projectId]);

    // 输入了新密码就必须是 4–6 位数字；已有密码留空表示保持不动。
    const keepExistingPasscode = Boolean(share?.hasPasscode) && passcodeOn && passcode === "";
    const passcodeValid = !passcodeOn || keepExistingPasscode || /^\d{4,6}$/.test(passcode);
    const canSave = Boolean(projectId) && !loading && passcodeValid && !busy;

    const submit = async () => {
        if (!projectId || !canSave) return;
        setBusy(true);
        setError(null);
        try {
            const next = await saveShare(projectId, {
                passcode: !passcodeOn ? null : keepExistingPasscode ? undefined : passcode,
                expiry: expiry === "permanent" ? null : expiry,
            });
            setShare(next);
            setPasscode("");
            setConfirmStop(false);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "没有保存成功，请稍后重试。");
        } finally {
            setBusy(false);
        }
    };

    const stop = async () => {
        if (!projectId || !share) return;
        if (!confirmStop) {
            setConfirmStop(true);
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await revokeShare(share.token);
            setShare(null);
            setPasscodeOn(false);
            setPasscode("");
            setExpiry("permanent");
            setConfirmStop(false);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "没有停止成功，请稍后重试。");
        } finally {
            setBusy(false);
        }
    };

    const url = share ? `${location.origin}/s/${share.token}` : "";

    return <Dialog open={Boolean(projectId)} onOpenChange={(open) => { if (!open) close(); }}>
        <DialogContent className="sm:max-w-md">
            <DialogHeader>
                <DialogTitle>分享画布</DialogTitle>
            </DialogHeader>

            {loading ? <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 aria-hidden className="size-4 animate-spin" />读取中…</div>
                : failed ? <p className="rounded-lg border border-dashed border-border py-8 text-center text-sm text-muted-foreground">分享状态暂时无法读取</p>
                    : <>
                        {share ? <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                                <Input readOnly value={url} aria-label="分享链接" className="h-9 font-mono text-xs" onFocus={(event) => event.currentTarget.select()} />
                                <Button type="button" variant="outline" size="icon" aria-label="复制链接" onClick={() => void copyText(url, "链接已复制").then((copied) => { setCopied(copied); if (copied) setTimeout(() => setCopied(false), 1500); })}>
                                    {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                                </Button>
                            </div>
                            <p className="text-xs text-muted-foreground">已访问 {share.views} 次 · {expiryLabel(share)}</p>
                        </div> : null}

                        <div className="space-y-3 rounded-lg border border-border p-3.5">
                            <label className="flex items-center justify-between gap-3 text-sm">
                                访问密码
                                <Switch size="sm" checked={passcodeOn} onCheckedChange={(checked) => { setPasscodeOn(checked); if (checked !== Boolean(share?.hasPasscode)) setPasscode(""); }} />
                            </label>
                            {passcodeOn ? <Input
                                value={passcode}
                                onChange={(event) => setPasscode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                                inputMode="numeric"
                                autoComplete="off"
                                aria-label="访问密码"
                                placeholder={keepExistingPasscode ? "保持当前密码" : "4–6 位数字"}
                                aria-invalid={!passcodeValid}
                                className="h-9 font-mono tracking-[0.3em] placeholder:font-sans placeholder:tracking-normal placeholder:text-sm"
                            /> : null}
                            <div className="flex items-center justify-between gap-3 text-sm">
                                有效期
                                <Select value={expiry} onValueChange={(value) => setExpiry(value as ExpiryChoice)}>
                                    <SelectTrigger size="sm" className="w-32">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {EXPIRY_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>

                        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

                        <div className="flex items-center justify-between gap-3">
                            {share ? <Button type="button" variant="ghost" size="sm" disabled={busy} className={cn(confirmStop ? "text-destructive" : "text-muted-foreground")} onClick={() => void stop()}>
                                {confirmStop ? "确认停止分享" : "停止分享"}
                            </Button> : <span />}
                            <Button type="button" size="sm" disabled={!canSave} onClick={() => void submit()}>
                                {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
                                {share ? "保存" : "创建链接"}
                            </Button>
                        </div>
                    </>}
        </DialogContent>
    </Dialog>;
}
