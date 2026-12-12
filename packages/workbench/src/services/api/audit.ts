/** 管理员操作记录。 */

export type AuditItem = {
    id: string;
    actorId: string;
    actorName: string;
    action: string;
    targetId: string | null;
    targetName: string | null;
    detail: string | null;
    createdAt: string;
};

export async function listAudit(limit = 100): Promise<AuditItem[]> {
    const response = await fetch(`/api/admin/audit?limit=${limit}`, { credentials: "same-origin", headers: { accept: "application/json" } });
    const data = (await response.json().catch(() => null)) as { ok?: boolean; items?: AuditItem[]; error?: { message?: string } } | null;
    if (!response.ok || data?.ok === false) throw new Error(data?.error?.message ?? "操作记录暂时无法读取。");
    return Array.isArray(data?.items) ? data.items : [];
}
