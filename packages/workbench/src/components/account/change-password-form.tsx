import { useState, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";

import { changePassword, type SessionUser } from "@workbench/services/auth/client";

/** 改密码表单：首次登录强制改密与账号菜单里的主动改密共用同一套校验。 */
export function ChangePasswordForm({ submitLabel = "保存", onChanged }: { submitLabel?: string; onChanged: (user: SessionUser) => void }) {
    const [current, setCurrent] = useState("");
    const [next, setNext] = useState("");
    const [confirm, setConfirm] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (busy) return;
        if (!current) { setError("请输入当前密码。"); return; }
        if (next.length < 8) { setError("新密码至少 8 位。"); return; }
        if (next !== confirm) { setError("两次输入的新密码不一致。"); return; }
        setBusy(true);
        setError(null);
        try {
            const result = await changePassword(current, next);
            if (result.ok) onChanged(result.user);
            else setError(result.message);
        } finally {
            setBusy(false);
        }
    };

    return <form onSubmit={submit} className="space-y-3">
        <div className="space-y-1.5">
            <Label htmlFor="password-current" className="text-xs text-stone-500 dark:text-stone-400">当前密码</Label>
            <Input id="password-current" type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} className="h-9" />
        </div>
        <div className="space-y-1.5">
            <Label htmlFor="password-next" className="text-xs text-stone-500 dark:text-stone-400">新密码</Label>
            <Input id="password-next" type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} className="h-9" />
        </div>
        <div className="space-y-1.5">
            <Label htmlFor="password-confirm" className="text-xs text-stone-500 dark:text-stone-400">确认新密码</Label>
            <Input id="password-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} className="h-9" />
        </div>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <Button type="submit" className="w-full" disabled={busy}>
            {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
            {submitLabel}
        </Button>
    </form>;
}
