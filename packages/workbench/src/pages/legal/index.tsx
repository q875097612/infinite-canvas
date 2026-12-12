type LegalKind = "terms" | "privacy";

const sections: Record<LegalKind, { title: string; updated: string; blocks: { heading: string; body: string[] }[] }> = {
    terms: {
        title: "服务条款",
        updated: "2026-12-12",
        blocks: [
            {
                heading: "1. 服务说明",
                body: [
                    "无限画布提供画布编辑、图片/视频/音频生成与 Agent 对话等能力。生成能力由第三方模型服务商提供，本服务负责转发请求、记录用量并结算积分。",
                    "服务按现状提供，可能因维护、上游服务故障或网络原因中断。",
                ],
            },
            {
                heading: "2. 账号",
                body: [
                    "账号由管理员创建或凭邀请码注册，一人一号，请勿与他人共用或转让。",
                    "请妥善保管密码。因密码泄露造成的损失由账号持有人承担；发现异常请立即修改密码并联系管理员。",
                    "管理员可在必要时禁用违规账号。",
                ],
            },
            {
                heading: "3. 积分与费用",
                body: [
                    "使用系统渠道生成内容会消耗积分，单价由管理员配置并显示在设置中；使用自己配置的渠道不消耗积分。",
                    "积分仅在生成成功时扣除，失败或取消不扣费。积分不可兑换现金、不可转让。",
                    "积分余额与流水可在「设置 → 账户」查看。",
                ],
            },
            {
                heading: "4. 内容与版权",
                body: [
                    "你上传的素材与生成的作品归你所有，本服务不主张版权。",
                    "你需确保上传内容不侵犯他人权利、不违反法律法规。因上传内容引发的纠纷由上传者自行承担。",
                    "请勿上传违法、侵权或包含他人隐私的内容；管理员有权删除违规内容。",
                ],
            },
            {
                heading: "5. 使用限制",
                body: [
                    "禁止攻击、扫描、压测本服务，禁止绕过配额、并发限制或计费逻辑，禁止批量抓取他人作品。",
                    "违反上述限制的账号会被限制或停用。",
                ],
            },
            {
                heading: "6. 免责",
                body: [
                    "生成结果由第三方模型产生，可能存在错误、偏见或不准确，请自行判断后使用。",
                    "因上游模型服务中断、限流、价格调整导致的不可用或扣费异常，本服务会尽力恢复并核对积分，但不承担间接损失。",
                ],
            },
            {
                heading: "7. 变更与终止",
                body: [
                    "条款可能随功能调整更新，更新后继续使用即视为接受。",
                    "你可以随时在「设置 → 账户」导出数据或注销账号，注销后数据不可恢复。",
                ],
            },
            {
                heading: "8. 联系方式",
                body: ["如有疑问或投诉，请联系站点管理员。"],
            },
        ],
    },
    privacy: {
        title: "隐私政策",
        updated: "2026-12-12",
        blocks: [
            {
                heading: "1. 我们收集什么",
                body: [
                    "账号信息：用户名、密码哈希（不保存明文密码）、角色与注册时间。",
                    "创作数据：画布、素材文件、生成记录与对话内容，用于在你登录时展示与继续编辑。",
                    "用量信息：模型调用次数、消耗积分、磁盘占用。",
                    "访问信息：登录会话 Cookie、必要的访问日志（用于排查故障与防止滥用）。",
                ],
            },
            {
                heading: "2. 用来做什么",
                body: [
                    "提供登录、保存与同步你的作品；计算积分与配额；排查故障与安全审计。",
                    "不会将你的数据用于广告投放，也不会出售给第三方。",
                ],
            },
            {
                heading: "3. 存放在哪里",
                body: [
                    "本服务为自托管部署，数据保存在站点所有者自己的服务器上（数据库与文件目录），不经过第三方云存储。",
                    "管理员可以在数据库层面看到账号与用量信息，但接口不会把密码或密钥原文返回给页面。",
                ],
            },
            {
                heading: "4. 与第三方共享",
                body: [
                    "生成内容时，你输入的提示词、参考素材会发送给你所选渠道对应的模型服务商，由其按自身隐私政策处理。",
                    "使用系统渠道时同样会发送给系统渠道配置的服务商。请勿在提示词中填写身份证号、银行卡号等敏感信息。",
                ],
            },
            {
                heading: "5. 保存期限与删除",
                body: [
                    "账号存续期间，创作数据一直保留。",
                    "你可以在「设置 → 账户」导出全部结构化数据，或注销账号。注销会立即删除账号、画布、素材与积分流水，备份中的副本会随备份轮转逐步清除。",
                ],
            },
            {
                heading: "6. 你的权利",
                body: [
                    "查看与导出：设置 → 账户 →「导出我的数据」。",
                    "更正：用户名与密码可由管理员协助修改。",
                    "删除：设置 → 账户 →「注销账号」。",
                ],
            },
            {
                heading: "7. Cookie",
                body: [
                    "只使用一个会话 Cookie（ic_session），用于保持登录状态，不用于跨站跟踪。",
                    "分享页的访问密码会在本机写入一个 12 小时有效的 Cookie。",
                ],
            },
            {
                heading: "8. 联系方式",
                body: ["隐私相关问题请联系站点管理员。"],
            },
        ],
    },
};

/** 服务条款 / 隐私政策：静态页，未登录也能看。 */
export default function LegalPage({ kind }: { kind: LegalKind }) {
    const page = sections[kind];
    return <div className="min-h-screen bg-background text-foreground">
        <div className="mx-auto max-w-2xl px-6 py-12">
            <a href="/" className="text-xs text-stone-500 hover:underline dark:text-stone-400">← 返回首页</a>
            <h1 className="mt-4 text-2xl font-semibold">{page.title}</h1>
            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">更新日期：{page.updated}</p>
            <div className="mt-8 space-y-7">
                {page.blocks.map((block) => <section key={block.heading}>
                    <h2 className="text-sm font-semibold">{block.heading}</h2>
                    {block.body.map((line) => <p key={line} className="mt-2 text-sm leading-7 text-stone-600 dark:text-stone-300">{line}</p>)}
                </section>)}
            </div>
            <div className="mt-12 flex gap-4 border-t border-stone-200 pt-6 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
                <a href="/terms" className="hover:underline">服务条款</a>
                <a href="/privacy" className="hover:underline">隐私政策</a>
            </div>
        </div>
    </div>;
}
