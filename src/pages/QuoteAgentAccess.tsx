import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Check, Copy, KeyRound, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { quoteAgentConfig, quoteAgentEnvironment, type QuoteAgentClient, type QuoteAgentShell } from "@/lib/quoteAgentConfig";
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

export default function QuoteAgentAccess() {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const tokens = trpc.quote.agentTokens.list.useQuery(undefined, { retry: false });
  const createToken = trpc.quote.agentTokens.create.useMutation({
    onSuccess: async result => {
      setIssued(result.token);
      setNewName("");
      await utils.quote.agentTokens.list.invalidate();
    },
  });
  const revokeToken = trpc.quote.agentTokens.revoke.useMutation({
    onSuccess: async () => { await utils.quote.agentTokens.list.invalidate(); },
  });
  const [newName, setNewName] = useState("Codex");
  const [client, setClient] = useState<QuoteAgentClient>("codex");
  const [shell, setShell] = useState<QuoteAgentShell>("bash");
  const config = quoteAgentConfig(client, typeof window === "undefined" ? "" : window.location.origin, shell);
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState("");

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const mcpUrl = `${origin}/api/mcp/rpc`;
  const tokenForConfig = issued ?? "<你的访问令牌>";
  const curlBaselines = `curl -s ${origin}/api/mcp/baselines \\\n  -H "Authorization: Bearer ${tokenForConfig}"`;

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
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setCopied("");
    }
  }

  return (
    <div className="quote-theme mx-auto w-full max-w-4xl space-y-5 pb-6">
      <QuotePageHeader
        onBack={() => navigate("/quotes")}
        eyebrow="FDE · AGENT ACCESS"
        title="Agent 接入"
        description="让 FDE 自己的 Codex / Hermes / Claude Code 读取公司价目表，在本地分析客户材料、试算公开金额，再把结构化草稿推回公共报价系统。价目表与团队记忆由所有人共用。"
        actions={<span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700"><ShieldCheck className="size-3.5" />Agent 只能创建草稿</span>}
      />

      <section className="rounded-2xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900"><KeyRound className="size-4 text-zinc-400" />1. 创建个人访问令牌</h2>
            <p className="mt-0.5 text-xs text-zinc-500">这是 FDE 个人访问令牌（PAT），不是模型 API Key。令牌绑定你的账号，明文只显示一次。</p>
          </div>
          <div className="flex items-end gap-2">
            <Input value={newName} onChange={event => setNewName(event.target.value)} maxLength={60} aria-label="令牌用途" placeholder="例如：Codex / Hermes" className="h-9 w-44" />
            <Button className="h-9 rounded-lg" onClick={() => createToken.mutate({ name: newName })} disabled={!newName.trim() || createToken.isPending}>
              {createToken.isPending ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}生成令牌
            </Button>
          </div>
        </div>

        {createToken.error && <p role="alert" className="border-b border-zinc-100 px-5 py-3 text-sm text-red-600">{createToken.error.message}</p>}

        {issued && (
          <div className="border-b border-zinc-100 bg-amber-50/70 px-5 py-4">
            <p className="text-xs font-medium text-amber-900">令牌只显示这一次，请立即复制并妥善保存。</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg border border-amber-200 bg-white px-3 py-2 font-mono text-xs text-zinc-800">{issued}</code>
              <Button size="sm" variant="outline" onClick={() => copy(issued, "token")}>{copied === "token" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}复制</Button>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-amber-800">请在本机替换环境变量示例中的令牌占位符。离开本页后不再显示明文。</p>
          </div>
        )}

        <div className="divide-y divide-zinc-100">
          {tokens.isLoading ? (
            <div role="status" className="flex items-center gap-2 px-5 py-6 text-sm text-zinc-500"><Loader2 className="size-4 animate-spin" />正在加载令牌…</div>
          ) : (tokens.data?.length ?? 0) === 0 ? (
            <p className="px-5 py-6 text-sm text-zinc-500">还没有令牌。生成一个后，就可以在自己的 Agent 中连接报价系统。</p>
          ) : tokens.data?.map(token => (
            <div key={token.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-800">{token.name}{token.revokedAt && <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">已撤销</span>}</p>
                <p className="mt-0.5 text-[11px] text-zinc-400"><span className="font-mono">{token.prefix}</span> · 创建 {formatDateTime(token.createdAt)} · {token.lastUsedAt ? `最近使用 ${formatDateTime(token.lastUsedAt)}` : "未使用"}</p>
              </div>
              {!token.revokedAt && (
                <Button size="sm" variant="ghost" className="text-zinc-400 hover:bg-red-50 hover:text-red-600" disabled={revokeToken.isPending} onClick={() => { if (window.confirm(`撤销令牌「${token.name}」？使用它的 Agent 会立即失效。`)) revokeToken.mutate({ id: token.id }); }}><Trash2 className="size-3.5" />撤销</Button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-5">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">2. 连接你的 Agent</h2>
          <p className="mt-0.5 text-xs leading-5 text-zinc-500">服务端地址：<code>{mcpUrl}</code>。使用 MCP Streamable HTTP 和个人访问令牌。</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="选择 Agent 客户端">
          {([ ["codex", "Codex"], ["hermes", "Hermes"], ["claude", "Claude Code"], ["generic", "通用 MCP JSON"] ] as const).map(([value, label]) => <Button key={value} size="sm" variant={client === value ? "default" : "outline"} aria-pressed={client === value} onClick={() => setClient(value)}>{label}</Button>)}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-zinc-700">先设置本机环境变量</p>
          <div className="flex flex-wrap gap-2">{([ ["bash", "Bash / zsh"], ["powershell", "Windows PowerShell"] ] as const).map(([value, label]) => <Button key={value} size="sm" variant={shell === value ? "secondary" : "ghost"} aria-pressed={shell === value} onClick={() => setShell(value)}>{label}</Button>)}<Button size="sm" variant="ghost" onClick={() => copy(quoteAgentEnvironment(shell), "environment")}>{copied === "environment" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}复制环境变量示例</Button></div>
          <pre className="whitespace-pre-wrap break-all rounded-xl bg-[#18181b] p-3.5 text-[11px] leading-5 text-zinc-100"><code>{quoteAgentEnvironment(shell)}</code></pre>
          <p className="text-[11px] leading-5 text-zinc-500">在本机替换占位符；只对当前终端及其子进程生效。然后从这个终端启动客户端。桌面宿主需配置其可继承的环境变量并完全退出后重启。不要把真实令牌提交到仓库、共享文档或日志。</p>
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-zinc-700">{config.location}</p>
            <Button size="sm" variant="ghost" onClick={() => copy(config.text, "config")}>{copied === "config" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}复制配置</Button>
          </div>
          <pre className="whitespace-pre-wrap break-all rounded-xl border border-zinc-200 bg-[#18181b] p-3.5 text-[11px] leading-5 text-zinc-100"><code>{config.text}</code></pre>
          <p className="text-[11px] leading-5 text-zinc-500">{config.hint}</p>
          <p className="text-[11px] leading-5 text-zinc-500">配置依据客户端官方格式；连接后应能列出下方 6 个工具。尚未在真实 Codex / Hermes 客户端逐一验收。遇到 401 请检查 PAT 及宿主环境变量。</p>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-[11px] leading-5 text-zinc-500">
          连接后 Agent 会看到 6 个工具：<span className="font-medium text-zinc-700">list_quote_baselines</span>、<span className="font-medium text-zinc-700">simulate_quote_margin</span>、<span className="font-medium text-zinc-700">create_quote_draft</span>、<span className="font-medium text-zinc-700">get_quote_diff</span>、<span className="font-medium text-zinc-700">search_quote_memory</span>、<span className="font-medium text-zinc-700">add_quote_memory</span>。不暴露内部人天成本，也不能导出正式报价或绕过审批。
        </div>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white">
        <details>
          <summary className="flex cursor-pointer items-center justify-between gap-3 px-5 py-4 text-sm text-zinc-700"><span><span className="font-semibold text-zinc-900">3. 给 Agent 的 SKILL</span><span className="ml-2 text-xs text-zinc-400">复制到 Codex / Hermes / Claude 的 skill 或直接贴进对话</span></span><span className="text-xs text-zinc-400">展开</span></summary>
          <div className="border-t border-zinc-100 p-5">
            <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => copy(SKILL_MD, "skill")}>{copied === "skill" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{copied === "skill" ? "已复制" : "复制 SKILL.md"}</Button></div>
            <pre className="mt-3 whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-[11px] leading-6 text-zinc-700"><code>{SKILL_MD}</code></pre>
          </div>
        </details>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white">
        <details>
          <summary className="cursor-pointer px-5 py-4 text-sm text-zinc-700"><span className="font-semibold text-zinc-900">不用 MCP？直接调 REST</span><span className="ml-2 text-xs text-zinc-400">脚本、Python 或自建 Agent 均可</span></summary>
          <div className="border-t border-zinc-100 p-5">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead><tr className="border-b border-zinc-200 text-zinc-500"><th className="py-2 pr-3 font-medium">方法</th><th className="py-2 px-3 font-medium">路径</th><th className="py-2 pl-3 font-medium">用途</th></tr></thead>
                <tbody className="divide-y divide-zinc-100">
                  {restRows.map(row => <tr key={`${row.method}-${row.path}`}><td className="py-2 pr-3"><span className={row.method === "GET" ? "rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700" : "rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] text-red-700"}>{row.method}</span></td><td className="py-2 px-3 font-mono text-[11px] text-zinc-700">{row.path}</td><td className="py-2 pl-3 text-zinc-500">{row.description}</td></tr>)}
                </tbody>
              </table>
            </div>
            <div className="mt-4 space-y-2">
              <div className="flex items-center justify-between gap-2"><p className="text-xs font-medium text-zinc-700">示例：读取基线</p><Button size="sm" variant="ghost" onClick={() => copy(curlBaselines, "curl")}>{copied === "curl" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{copied === "curl" ? "已复制" : "复制"}</Button></div>
              <pre className="whitespace-pre-wrap break-all rounded-xl border border-zinc-200 bg-[#18181b] p-3.5 text-[11px] leading-5 text-zinc-100"><code>{curlBaselines}</code></pre>
            </div>
          </div>
        </details>
      </section>

      <p className="px-1 text-[11px] leading-5 text-zinc-400">安全边界：令牌可随时撤销；Agent 只能读取对外价目表、试算与创建草稿。正式报价导出、毛利跌破红线的放行仍必须在 Web 端由负责人操作。</p>
    </div>
  );
}
