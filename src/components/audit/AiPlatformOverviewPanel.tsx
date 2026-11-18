import { useState } from "react";
import { Link } from "react-router";
import { Bot, Cloud, KeyRound, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import type { AiChecks } from "@contracts/aiService";
import { trpc } from "@/providers/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { AiChecksStrip, SettingsStatusBadge, type SettingsBadgeTone } from "@/components/settings/settingsUi";

const FACTS_CLASS = "flex items-baseline justify-between gap-3 border-b border-zinc-100 py-1 last:border-b-0";
const FACTS_GRID_CLASS = "grid gap-x-8 gap-y-2 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 sm:grid-cols-2";
const SECONDARY_BUTTON_CLASS =
  "inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50";

/** 「对接」Tab：主链路（openJiuwen）与兜底链路（商汤）的当前生效状态、连接口径与一键自检。 */
export function AiPlatformOverviewPanel() {
  const utils = trpc.useUtils();
  const status = trpc.aiSettings.openjiuwenStatus.useQuery(undefined, { retry: false, refetchInterval: 60_000 });
  const agentsQuery = trpc.aiSettings.openjiuwenAgents.useQuery(undefined, { retry: false });
  const testSaved = trpc.aiSettings.openjiuwenTestSaved.useMutation({
    onSuccess: () => { void utils.aiSettings.openjiuwenStatus.invalidate(); },
  });

  const fallback = trpc.aiSettings.get.useQuery(undefined, { retry: false, refetchInterval: 60_000 });
  const [fallbackChecks, setFallbackChecks] = useState<AiChecks | null>(null);
  const [fallbackError, setFallbackError] = useState("");
  const testFallback = trpc.aiSettings.test.useMutation({
    onSuccess: data => { setFallbackChecks(data); setFallbackError(""); },
    onError: error => setFallbackError(error.message),
  });

  const defaultAgent = agentsQuery.data?.agents.find(agent => agent.shortCode === status.data?.agentShortCode);
  const contractAgent = agentsQuery.data?.agents.find(agent => agent.shortCode === (status.data?.contractShortCode ?? status.data?.agentShortCode));

  const facts = [
    ["认证地址", status.data?.authBase],
    ["网关地址", status.data?.gateway],
    ["Realm", status.data?.realm],
    ["Client ID", status.data?.clientId],
    ["工作空间", status.data?.workspaceId],
    ["默认智能体", defaultAgent ? `${defaultAgent.name} · ${defaultAgent.shortCode}` : status.data?.agentShortCode],
    ["合同审查", contractAgent ? contractAgent.name : (status.data?.contractShortCode ?? "复用默认")],
  ] as const;

  const state = status.data?.state ?? "unconfigured";
  const badge: { tone: SettingsBadgeTone; text: string } =
    state === "enabled"
      ? { tone: "ok", text: status.data?.source === "database" ? "已启用 · 配置来自数据库" : "已启用 · 环境变量" }
      : state === "disabled"
        ? { tone: "warning", text: "已停用 · 入口自动降级商汤/规则" }
        : state === "error"
          ? { tone: "error", text: "配置异常" }
          : { tone: "neutral", text: "未配置 · 入口降级商汤/规则" };

  const fallbackState = fallback.error ? "error" : (fallback.data?.state ?? "unconfigured");
  const fallbackBadge: { tone: SettingsBadgeTone; text: string } =
    fallbackState === "configured"
      ? { tone: "ok", text: "已配置 · 直连与兜底可用" }
      : fallbackState === "disabled"
        ? { tone: "warning", text: "已停用 · 不再兜底" }
        : fallbackState === "error"
          ? { tone: "error", text: "配置读取异常" }
          : { tone: "warning", text: "未配置 · 无兜底能力" };

  const fallbackFacts = [
    ["服务地址", fallback.data?.baseUrl],
    ["文本模型", fallback.data?.model],
    ["录音模型", fallback.data?.audioModel],
    ["API Key", fallback.data?.hasKey ? "已保存密文" : "未配置"],
  ] as const;

  const fallbackReady = fallbackState === "configured" && !!fallback.data;
  const showFallbackChecks = fallbackChecks ?? fallback.data?.checks ?? null;

  return (
    <div className="space-y-4">
      {/* 主链路：openJiuwen 智能体平台 */}
      <Card>
        <CardContent className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <Bot className="size-4.5" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-zinc-900">openJiuwen 智能体平台 · 主链路</h3>
                <p className="text-xs text-zinc-500">三个入口共用同一套连接与降级策略；配置与审计都在这个页面。</p>
              </div>
            </div>
            <SettingsStatusBadge tone={badge.tone} text={badge.text} />
          </div>

          <div className={FACTS_GRID_CLASS}>
            {facts.map(([label, value]) => (
              <div key={label} className={FACTS_CLASS}>
                <span className="text-[11px] tracking-[0.04em] text-zinc-500">{label}</span>
                <span className="truncate font-mono text-[11.5px] text-zinc-800">{value || "—"}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => testSaved.mutate()} disabled={testSaved.isPending} className={SECONDARY_BUTTON_CLASS}>
              {testSaved.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
              测试当前生效配置
            </button>
            {status.data?.checkedAt && <span className="text-[11px] text-zinc-400">上次检测：{new Date(status.data.checkedAt).toLocaleString()}</span>}
          </div>

          {(() => {
            const checks = testSaved.data ?? status.data?.checks;
            if (!checks) return null;
            return (
              <div className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-700">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>token {checks.tokenOk ? `✓ ${checks.tokenLatencyMs ?? "?"}ms` : `✗ ${checks.tokenError ?? "失败"}`}</span>
                  <span>agent {checks.agentOk ? `✓ ${checks.agentLatencyMs ?? "?"}ms` : `✗ ${checks.agentError ?? "失败"}`}</span>
                  {checks.toolCount != null && <span>工具 {checks.toolCount} 个</span>}
                </p>
                {!checks.agentOk && <p className="mt-1 text-[11px] text-zinc-500">{checks.checkedNote}</p>}
              </div>
            );
          })()}
        </CardContent>
      </Card>

      {/* 兜底链路：商汤（SenseAudio） */}
      <Card>
        <CardContent className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <Cloud className="size-4.5" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-zinc-900">商汤 API（SenseAudio）· 兜底链路</h3>
                <p className="text-xs text-zinc-500">知识包、周报与录音转写直连；openJiuwen 失败或停用时回落到这里。</p>
              </div>
            </div>
            <SettingsStatusBadge tone={fallbackBadge.tone} text={fallbackBadge.text} />
          </div>

          <div className={FACTS_GRID_CLASS}>
            {fallbackFacts.map(([label, value]) => (
              <div key={label} className={FACTS_CLASS}>
                <span className="text-[11px] tracking-[0.04em] text-zinc-500">{label}</span>
                <span className="truncate font-mono text-[11.5px] text-zinc-800">{value || "—"}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => { setFallbackError(""); testFallback.mutate({ expectedVersion: fallback.data?.version ?? 0 }); }}
              disabled={testFallback.isPending || !fallbackReady}
              className={SECONDARY_BUTTON_CLASS}
            >
              {testFallback.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
              测试兜底配置
            </button>
            <Link to="/ai-middle?tab=settings" className={SECONDARY_BUTTON_CLASS}>
              <KeyRound className="size-4" aria-hidden />
              去设置
            </Link>
            {fallback.data?.checkedAt && <span className="text-[11px] text-zinc-400">上次保存时检测：{new Date(fallback.data.checkedAt).toLocaleString()}</span>}
            {!fallbackReady && !fallback.error && <span className="text-[11px] text-zinc-400">先在设置 Tab 完成商汤配置并启用，才可测试。</span>}
          </div>

          {(fallbackError || fallback.error) && (
            <p role="alert" className="text-xs text-red-700">{fallbackError || fallback.error?.message}</p>
          )}
          {showFallbackChecks && (
            <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
              <AiChecksStrip checks={showFallbackChecks} />
            </div>
          )}
        </CardContent>
      </Card>

      <p className="flex items-center gap-1.5 text-[11px] leading-4 text-zinc-400">
        <ShieldCheck className="size-3" aria-hidden />
        对接、审计、设置（含商汤兜底）都在本页 Tab 内；新增中台能力时优先扩展这里，不再散落到其他页面。
      </p>
    </div>
  );
}
