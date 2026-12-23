import { issuableScopes, scopeLabels, type IssuableScope } from "@contracts/agentScopes";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy, KeyRound, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useConfirm } from "@/components/common/AppConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { quoteAgentSetup, verifyAgentConnection, type QuoteAgentClient } from "@/lib/quoteAgentConfig";
import { formatDateTime } from "@/lib/quote";

const SKILL_MD = `---
name: fde-quote-skill
description: 分析客户需求文档、架构图或代码库后，查询公司最新 FDE 报价基线，试算公开金额并向公共报价系统推送结构化报价草稿，由负责人在 Web 页面核对毛利。
---
1. 阅读客户需求、标书或代码库，提炼部署环境、算力类型、系统对接数量与交付边界。
2. 调用 MCP 工具 list_quote_baselines 获取最新角色单价、税率、毛利红线与原子工作块（严禁凭记忆估算工时）。
3. 按工作块组装 items，调用 simulate_quote_margin 试算含税总价与税额。返回 REVIEW_REQUIRED 时，在 Web 页面核对内部成本和毛利；Agent 不获得成本相关的判断结果。
4. 调用 create_quote_draft 把最终方案与风险点推送到公共报价系统，输出 preview_url 给商务继续审批与导出。
5. 需要解释调价时调用 get_quote_diff；客户反馈与成交结果用 add_quote_memory 写入团队共享记忆。`;

type CodeBlockProps = {
  label: string;
  code: string;
  copied: boolean;
  onCopy: () => void;
  /** 令牌尚未生成时的 Header 右侧提示。 */
  note?: ReactNode;
};

/** 代码块：浅灰高定风格（红白灰主题），文件路径/用途与复制按钮内嵌在顶部 Header。 */
function CodeBlock({ label, code, copied, onCopy, note }: CodeBlockProps) {
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-zinc-200 bg-zinc-100/80 px-4 py-2 text-xs text-zinc-600">
        <span className="w-full min-w-0 truncate font-mono text-[11px] text-zinc-500 sm:w-auto sm:flex-1">{label}</span>
        <div className="flex shrink-0 items-center gap-2">
          {note}
          <button
            type="button"
            onClick={onCopy}
            aria-label={`复制${label}`}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-700 shadow-xs transition-colors hover:border-red-200 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}{copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      <pre className="whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-zinc-800">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** 折叠卡片：与第 3/4 步共用同一套「展开 ▾ / 收起 ▴」，去掉浏览器默认三角。 */
function FoldCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white">
      <details onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 text-sm text-zinc-700 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0"><span className="font-semibold text-zinc-900">{title}</span>{subtitle && <span className="ml-2 text-xs text-zinc-400">{subtitle}</span>}</span>
          <span aria-hidden className="shrink-0 text-xs text-zinc-400">{open ? "收起 ▴" : "展开 ▾"}</span>
        </summary>
        <div className="border-t border-zinc-100 p-5">{children}</div>
      </details>
    </section>
  );
}

/** Shared by personal settings and the existing administrator tab. */
export function AgentAccessCard() {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const tokens = trpc.quote.agentTokens.list.useQuery(undefined, { retry: false });
  const createToken = trpc.quote.agentTokens.create.useMutation({
    onSuccess: async result => {
      resetProbe();
      setIssued(result.token);
      setNewName("");
      await utils.quote.agentTokens.list.invalidate();
    },
  });
  const revokeToken = trpc.quote.agentTokens.revoke.useMutation({
    onSuccess: async (_, input) => {
      if (input.id === createToken.data?.id) hideToken();
      await utils.quote.agentTokens.list.invalidate();
    },
  });
  const clearRevoked = trpc.quote.agentTokens.clearRevoked.useMutation({
    onSuccess: async () => { setShowRevoked(false); await utils.quote.agentTokens.list.invalidate(); },
  });
  const [newName, setNewName] = useState("Codex");
  const [client, setClient] = useState<QuoteAgentClient>("codex");
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState("");
  const [showRevoked, setShowRevoked] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [scopes, setScopes] = useState<IssuableScope[]>(["project:read"]);
  const [probe, setProbe] = useState("");
  const [checking, setChecking] = useState(false);
  const sequence = useRef(0);

  function resetProbe() {
    sequence.current++;
    setChecking(false);
    setProbe("");
  }

  function hideToken() {
    resetProbe();
    setIssued(null);
    createToken.reset();
  }

  async function checkConnection() {
    if (!issued) return;
    const current = ++sequence.current;
    setChecking(true);
    setProbe("");
    try {
      const names = await verifyAgentConnection(issued);
      if (current === sequence.current) setProbe(names.length
        ? `工作台连接成功，可用工具 ${names.length} 个：${names.join("、")}`
        : "工作台连接成功，当前授权范围还没有已接入的工具。");
    } catch {
      if (current === sequence.current) setProbe("验证失败，请检查网络和令牌有效性，必要时重新生成。");
    } finally {
      if (current === sequence.current) setChecking(false);
    }
  }

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const mcpUrl = `${origin}/api/mcp/rpc`;
  const config = quoteAgentSetup(client, origin, issued ?? "");
  const curlBaselines = `curl -s ${origin}/api/mcp/baselines -H "Authorization: Bearer $FDE_QUOTE_TOKEN"`;
  const tokenNote = issued || client === "codex" ? undefined : <span className="text-[11px] text-zinc-400">生成令牌后自动填充</span>;

  // 主列表只保留生效中的令牌，已撤销历史默认折叠在底部。
  const activeTokens = useMemo(() => (tokens.data ?? []).filter(token => !token.revokedAt), [tokens.data]);
  const revokedTokens = useMemo(() => (tokens.data ?? []).filter(token => token.revokedAt), [tokens.data]);

  const restRows = useMemo(() => [
    { method: "GET", path: "/api/mcp/baselines", description: "角色单价、税率、红线与工作块（无内部成本）" },
    { method: "POST", path: "/api/mcp/simulate", description: "试算含税总价与 margin_status" },
    { method: "POST", path: "/api/mcp/quotes/draft", description: "创建 DRAFT 草稿，返回 Web 预览链接" },
    { method: "GET", path: "/api/mcp/quotes/:id/diff?base_ver=&target_ver=", description: "版本差额与逐行增删改" },
    { method: "GET", path: "/api/mcp/memory?customer=&query=", description: "检索团队共享报价记忆" },
    { method: "POST", path: "/api/mcp/memory", description: "写入客户反馈或成交结果" },
  ], []);

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setCopyError("");
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setCopied("");
      setCopyError("复制失败，请手动选择文本复制。");
    }
  }

  async function handleClearRevoked() {
    const count = revokedTokens.length;
    const confirmed = await confirmDialog({
      title: "清空已撤销记录？",
      description: `将删除 ${count} 条已撤销记录，生效中的令牌不受影响。`,
      confirmLabel: "确认清空",
      tone: "danger",
    });
    if (confirmed) clearRevoked.mutate();
  }

  return (
    <section className="quote-v3-rise overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-xs">
      <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <KeyRound className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900">Agent 接入 · 外部客户端</h2>
              <p className="text-[11px] leading-4 text-zinc-500">为自己的 Codex 等客户端创建个人令牌，按需授权并验证连接。</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-medium text-red-600 ring-1 ring-red-100">
              <ShieldCheck className="size-3.5" aria-hidden />仅限本人权限
            </span>
            <span aria-hidden className="text-xs text-zinc-400">{expanded ? "收起 ▴" : "展开 ▾"}</span>
          </div>
        </summary>

        <div className="space-y-5 border-t border-zinc-100 bg-zinc-50/40 p-5">
          {copyError && <p role="alert" className="rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-[11px] text-red-700">{copyError}</p>}
          <section className="rounded-2xl border border-zinc-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-4">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-900"><KeyRound className="size-4 text-zinc-400" />1. 创建个人访问令牌</h3>
                <p className="mt-0.5 text-xs text-zinc-500">令牌绑定当前账号，明文仅显示一次。历史令牌仅具有报价权限。</p>
              </div>
              <fieldset className="flex w-full flex-wrap gap-3 text-xs text-zinc-700">
                <legend className="mb-2 font-medium">授权范围（至少一项）</legend>
                {issuableScopes.map(scope => <label key={scope} className="flex items-center gap-1.5">
                  <input type="checkbox" className="accent-red-600" checked={scopes.includes(scope)}
                    onChange={event => setScopes(event.target.checked ? [...scopes, scope] : scopes.filter(item => item !== scope))} />
                  {scopeLabels[scope]}
                </label>)}
                <label className="flex items-center gap-1.5 text-zinc-400"><input type="checkbox" disabled />{scopeLabels["project:write"]}</label>
                <p className="w-full leading-5 text-zinc-500">项目查询仅限本人可读的项目，工具以验证结果为准。报价管理允许试算、创建草稿和读写团队报价记忆。</p>
              </fieldset>
              <div className="flex w-full flex-wrap items-end gap-2">
                <Input value={newName} onChange={event => setNewName(event.target.value)} maxLength={60} aria-label="令牌用途" placeholder="例如：Codex / Hermes" className="h-9 w-44" />
                <Button className="h-9 rounded-lg" onClick={() => createToken.mutate({ name: newName, scopes })} disabled={!scopes.length || !newName.trim() || createToken.isPending}>
                  {createToken.isPending ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}生成令牌
                </Button>
              </div>
            </div>

            {createToken.error && <p role="alert" className="border-b border-zinc-100 px-5 py-3 text-sm text-red-600">{createToken.error.message}</p>}

            {issued && (
              <div className="border-b border-zinc-100 bg-red-50/60 px-5 py-4">
                <p className="text-xs font-medium text-red-800">请立即保存到个人安全存储。Codex 通过环境变量读取令牌，请勿发给他人。</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-lg border border-red-200 bg-white px-3 py-2 font-mono text-xs text-zinc-800">{issued}</code>
                  <Button size="sm" variant="outline" onClick={() => copy(issued, "token")}>{copied === "token" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}复制</Button>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={checking} onClick={checkConnection}>{checking ? "正在验证…" : "验证连接"}</Button>
                  <Button size="sm" variant="ghost" onClick={hideToken}>隐藏令牌</Button>
                </div>
                <p role="status" className="mt-2 break-all text-xs leading-5">{probe}</p>
              </div>
            )}

            <div className="divide-y divide-zinc-100">
              {tokens.isLoading ? (
                <div role="status" className="flex items-center gap-2 px-5 py-4 text-sm text-zinc-500"><Loader2 className="size-4 animate-spin" />正在加载令牌…</div>
              ) : tokens.isError ? (
                <p role="alert" className="px-5 py-3 text-[11px] text-red-600">读取令牌失败：{tokens.error.message}</p>
              ) : activeTokens.length === 0 ? (
                <p className="px-5 py-3 text-[11px] text-zinc-400">当前没有生效中的令牌。生成一个后即可在自己的 Agent 中连接知行汇。</p>
              ) : activeTokens.map(token => (
                <div key={token.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-800">{token.name}</p>
                    <p className="mt-0.5 text-[11px] text-zinc-400"><span className="font-mono">{token.prefix}</span> · {token.scopes.map(scope => scopeLabels[scope]).join("、")} · 生效中 · 创建 {formatDateTime(token.createdAt)} · {token.lastUsedAt ? `最近使用 ${formatDateTime(token.lastUsedAt)}` : "未使用"}</p>
                  </div>
                  <Button size="sm" variant="ghost" className="text-zinc-400 hover:bg-red-50 hover:text-red-600" disabled={revokeToken.isPending} onClick={async () => {
                    const confirmed = await confirmDialog({
                      title: "撤销访问令牌？",
                      description: `令牌「${token.name}」撤销后将立即失效，使用它的 Agent 需要重新配置。`,
                      confirmLabel: "确认撤销",
                      tone: "danger",
                    });
                    if (confirmed) revokeToken.mutate({ id: token.id });
                  }}><Trash2 className="size-3.5" />撤销</Button>
                </div>
              ))}
            </div>

            {revokeToken.error && <p role="alert" className="border-t border-zinc-100 px-5 py-2 text-[11px] text-red-600">撤销失败：{revokeToken.error.message}</p>}

            {revokedTokens.length > 0 && (
              <div className="border-t border-zinc-100 px-5 py-2.5">
                <button
                  type="button"
                  onClick={() => setShowRevoked(value => !value)}
                  aria-expanded={showRevoked}
                  className="text-[11px] text-zinc-400 transition-colors hover:text-zinc-600"
                >查看已撤销的历史令牌 ({revokedTokens.length}) {showRevoked ? "▴" : "▾"}</button>

                {showRevoked && (
                  <div className="mt-2 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-zinc-400">只删除下面这些已撤销记录，生效中的令牌不受影响。</p>
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] text-zinc-500 hover:bg-red-50 hover:text-red-600" disabled={clearRevoked.isPending} onClick={handleClearRevoked}>
                        {clearRevoked.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" aria-hidden />}一键清空已撤销记录
                      </Button>
                    </div>
                    {clearRevoked.error && <p role="alert" className="text-[11px] text-red-600">清空失败：{clearRevoked.error.message}</p>}
                    <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-100 bg-zinc-50/60">
                      {revokedTokens.map(token => (
                        <div key={token.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <p className="min-w-0 text-[11px] text-zinc-500"><span className="font-medium text-zinc-600">{token.name}</span> · <span className="font-mono">{token.prefix}</span> · 撤销于 {formatDateTime(token.revokedAt ?? token.createdAt)}</p>
                          <span className="rounded bg-zinc-200/70 px-1.5 py-0.5 text-[10px] text-zinc-500">已撤销</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-zinc-200 bg-white">
            <div className="px-5 pt-5">
              <h3 className="text-sm font-semibold text-zinc-900">2. 连接你的 Agent</h3>
              <p className="mt-0.5 text-xs leading-5 text-zinc-500">服务端地址：<code className="break-all">{mcpUrl}</code>。使用 MCP Streamable HTTP 和个人访问令牌。</p>
            </div>
            <div className="mt-4 border-y border-zinc-100 bg-white px-5 py-2.5">
              <div className="flex flex-wrap gap-2" role="group" aria-label="选择 Agent 客户端">
                {([ ["codex", "Codex"], ["hermes", "Hermes"], ["claude", "Claude Code"], ["generic", "通用 MCP JSON"] ] as const).map(([value, label]) => <Button key={value} size="sm" variant={client === value ? "default" : "outline"} aria-pressed={client === value} onClick={() => setClient(value)}>{label}</Button>)}
              </div>
            </div>

            <div className="px-5 pb-4 pt-4">
              <CodeBlock label={config.label} code={config.text} copied={copied === "config"} onCopy={() => copy(config.text, "config")} note={tokenNote} />
              <p className="mt-2 text-[11px] leading-5 text-zinc-500">{config.hint}</p>
            </div>

            {client === "codex" && <div className="space-y-2 border-t border-zinc-100 px-5 py-4 text-xs leading-5 text-zinc-600">
              <p>在启动 Codex CLI 的同一终端中运行下方命令，按提示粘贴令牌。图形客户端需让启动进程也能读取该变量。</p>
              <pre className="whitespace-pre-wrap break-all rounded-lg bg-zinc-50 p-3">{"# Bash / Zsh\nprintf 'PAT: '; read -rs FDE_QUOTE_TOKEN; export FDE_QUOTE_TOKEN; printf '\\n'\n# PowerShell\n$env:FDE_QUOTE_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'PAT' -AsSecureString)).Password"}</pre>
              <p>页面验证仅检查工作台握手和工具列表。请在 Codex 中再次核对可用工具，无需发送令牌。</p>
            </div>}
          </section>

          <FoldCard title="3. 报价管理专用 SKILL" subtitle="复制到 Codex / Hermes / Claude 的 skill 或直接贴进对话">
            <CodeBlock label="SKILL.md" code={SKILL_MD} copied={copied === "skill"} onCopy={() => copy(SKILL_MD, "skill")} />
          </FoldCard>

          <FoldCard title="4. 报价管理 REST API" subtitle="脚本、Python 或自建 Agent 均可">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead><tr className="border-b border-zinc-200 text-zinc-500"><th className="py-2 pr-3 font-medium">方法</th><th className="py-2 px-3 font-medium">路径</th><th className="py-2 pl-3 font-medium">用途</th></tr></thead>
                <tbody className="divide-y divide-zinc-100">
                  {restRows.map(row => <tr key={`${row.method}-${row.path}`}><td className="py-2 pr-3"><span className={row.method === "GET" ? "rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700" : "rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] text-red-700"}>{row.method}</span></td><td className="py-2 px-3 font-mono text-[11px] text-zinc-700">{row.path}</td><td className="py-2 pl-3 text-zinc-500">{row.description}</td></tr>)}
                </tbody>
              </table>
            </div>
            <div className="mt-4 space-y-2">
              <p className="text-xs font-medium text-zinc-700">示例：读取基线</p>
              <CodeBlock label="curl" code={curlBaselines} copied={copied === "curl"} onCopy={() => copy(curlBaselines, "curl")} />
            </div>
          </FoldCard>
        </div>
      </details>
    </section>
  );
}
