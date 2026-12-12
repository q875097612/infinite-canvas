/** 账号自助：导出数据、注销账号。 */

function messageOf(data: unknown, fallback: string) {
    const value = data as { error?: { message?: string } } | null;
    return typeof value?.error?.message === "string" && value.error.message ? value.error.message : fallback;
}

/** 下载一份 JSON：画布、素材清单、渠道配置与积分流水。 */
export async function exportAccountData(): Promise<void> {
    const response = await fetch("/api/account/export", { credentials: "same-origin" });
    if (!response.ok) throw new Error(messageOf(await response.json().catch(() => null), "数据导出失败，请稍后重试。"));
    const blob = await response.blob();
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "infinite-canvas-export.json";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 注销账号：服务端校验密码后删除账号、画布、素材与流水，不可恢复。 */
export async function deleteAccount(password: string): Promise<void> {
    const response = await fetch("/api/account/delete", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
    });
    if (response.ok) return;
    throw new Error(messageOf(await response.json().catch(() => null), "账号没有删除成功，请稍后重试。"));
}
