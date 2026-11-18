import { useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, BrainCircuit, ClipboardCheck, Loader2, MessageSquareWarning, Sparkles } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { useRetryingAiMutation } from "@/hooks/useRetryingAiMutation";
import { AiBusyRetryHint } from "@/components/quote/AiBusyRetryHint";

type Citation = {
  docKey: string;
  sourceType: string;
  quoteId: number | null;
  contractId: number | null;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  status: string;
  amountBandLabel: string;
  occurredAtMs: number;
};

type ReviewData = {
  source: "rule" | "rule+ai";
  findings: Array<{ severity: "blocker" | "warning" | "info"; area: string; message: string }>;
  summary: string;
  citations: Citation[];
  degraded?: string;
  latencyMs?: number;
};

type EstimateData = {
  computation: {
    lines: Array<{ name: string; kindLabel: string; effortDays: number; revenue: number; taxCategory: string; tax: number }>;
    netRevenue: number;
    totalTax: number;
    grandTotal: number;
    marginPct: number | null;
    belowFloor: boolean;
    taxBreakdown: Array<{ category: string; ratePct: number; revenueCents: number; taxCents: number }>;
    amountBandLabel: string;
  };
  narrative: string | null;
  degraded?: string;
  citations: Citation[];
};

type LooseMutation = {
  mutateAsync?: (input: unknown) => Promise<{ enabled: boolean; data: unknown }>;
  isPending?: boolean;
  error?: unknown;
  data?: { enabled: boolean; data: unknown } | null;
};

/** 测试桩可能没有 openjiuwenKb 命名空间：缺省 mutation 视为未启用。 */
const NO_MUTATION: LooseMutation = { isPending: false, error: null, data: null };

const SEVERITY_STYLES = {
  blocker: { badge: "bg-red-50 text-red-700", dot: "bg-red-500", label: "阻断" },
  warning: { badge: "bg-amber-50 text-amber-700", dot: "bg-amber-400", label: "警告" },
  info: { badge: "bg-zinc-100 text-zinc-600", dot: "bg-zinc-400", label: "提示" },
} as const;

const AREA_LABELS = {
  redline: "红线与审批",
  amount: "金额",
  completeness: "完整性",
  contract: "合同条款",
} as const;

function dayText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function CitationRow({ citation, index }: { citation: Citation; index: number }) {
  const to = citation.sourceType === "quote_contract" && citation.contractId
    ? `/contracts/${citation.contractId}`
    : citation.quoteId
      ? `/quotes/${citation.quoteId}`
      : null;
  const body = (
    <>
      <span className="shrink-0 font-mono text-[10px] text-zinc-400">[{index + 1}]</span>
      <span className="truncate text-[12px] font-medium text-zinc-800">{citation.title || "（无标题）"}</span>
      <span className="shrink-0 text-[10.5px] text-zinc-500">{citation.status} · {citation.amountBandLabel} · {dayText(citation.occurredAtMs)}</span>
    </>
  );
  return to ? (
    <Link to={to} className="group flex items-center gap-1.5 rounded px-1 py-1 transition-colors hover:bg-zinc-50">
      {body}
      <ArrowUpRight className="size-3 shrink-0 text-zinc-300 group-hover:text-zinc-500" aria-hidden />
    </Link>
  ) : (
    <div className="flex items-center gap-1.5 px-1 py-1">{body}</div>
  );
}

/**
 * 报价详情页「AI 起草 / 审查 / 试算」动作层（层③）。
 * 三项都只产建议：审查结论不落库、起草在新建报价页、试算金额全部来自服务端确定性公式。
 */
export function OpenjiuwenKbActionsPanel({ quoteId }: { quoteId: number }) {
  const [tab, setTab] = useState<"draft" | "review" | "estimate">("review");

  // 防御式访问：测试桩可能没有 openjiuwenKb 命名空间，缺省视为未启用。
  const kb = (trpc as {
    openjiuwenKb?: {
      review: { useMutation: () => LooseMutation & { mutateAsync?: (input: { quoteId: number }) => Promise<{ enabled: boolean; data: unknown }> } };
      estimate: { useMutation: () => LooseMutation & { mutateAsync?: (input: { items: unknown[]; discountPct?: number; quoteId?: number }) => Promise<{ enabled: boolean; data: unknown }> } };
      status: { useQuery: (input: undefined, opts?: unknown) => { data: { enabled: boolean } | undefined } };
    };
  }).openjiuwenKb;
  // busy 时自动重试（限次指数退避），重试期间由 AiBusyRetryHint 提示，不闪中间错误。
  const review = useRetryingAiMutation<{ quoteId: number }, { enabled: boolean; data: unknown }>(
    kb?.review.useMutation() ?? NO_MUTATION
  );
  const estimate = useRetryingAiMutation<{ items: unknown[]; discountPct?: number; quoteId?: number }, { enabled: boolean; data: unknown }>(
    kb?.estimate.useMutation() ?? NO_MUTATION
  );
  const status = kb?.status.useQuery(undefined, { retry: false, staleTime: 5 * 60_000 }) ?? { data: undefined };
  if (status.data && !status.data.enabled) return null;
  if (!kb) return null;

  type DetailData = {
    currentRevision?: { breakdownJson?: { config?: { mode?: string; mixedItems?: Array<Record<string, unknown>> } } };
  } | null;
  const detail = (trpc as {
    quote: { get: { useQuery: (input: { quoteId: number }, opts?: unknown) => { data: DetailData } } };
  }).quote.get.useQuery({ quoteId }, { enabled: Number.isFinite(quoteId), retry: false });

  const items = detail.data?.currentRevision?.breakdownJson?.config?.mode === "project"
    ? (detail.data.currentRevision.breakdownJson.config as { mixedItems?: Array<Record<string, unknown>> }).mixedItems ?? []
    : [];

  function runReview() {
    if (review.isPending || !review.mutate) return;
    review.mutate({ quoteId });
    setTab("review");
  }
  function runEstimate() {
    if (estimate.isPending || !items.length || !estimate.mutate) return;
    estimate.mutate({ items: items as never, discountPct: 100, quoteId });
    setTab("estimate");
  }

  const reviewData = review.data?.enabled ? (review.data.data as ReviewData | null) : null;
  const estimateData = estimate.data?.enabled ? (estimate.data.data as EstimateData | null) : null;

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <BrainCircuit className="h-4 w-4 text-zinc-500" aria-hidden />
          AI 起草 / 审查 / 试算
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-normal text-zinc-500">建议不落库</span>
          <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-normal text-zinc-400">
            <ClipboardCheck className="size-3" aria-hidden />
            金额按服务端规则
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div role="tablist" aria-label="AI 动作" className="flex flex-wrap gap-1.5">
          {([
            { key: "review", label: "审查", icon: MessageSquareWarning, run: runReview, busy: review.isPending, disabled: false, hint: "红线/金额/完整性/合同" },
            { key: "draft", label: "起草参考", icon: Sparkles, run: () => setTab("draft"), busy: false, disabled: true, hint: "从新建报价页的需求输入触发" },
            { key: "estimate", label: "试算说明", icon: ClipboardCheck, run: runEstimate, busy: estimate.isPending, disabled: !items.length, hint: items.length ? "确定性计价 + 汇总" : "本报价无明细行" },
          ] as const).map(item => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              disabled={item.disabled}
              onClick={() => { item.run(); }}
              title={item.hint}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-200 disabled:opacity-50",
                tab === item.key ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80",
              )}
            >
              {item.busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <item.icon className="size-3.5" aria-hidden />}
              {item.label}
            </button>
          ))}
        </div>

        {review.retry && <AiBusyRetryHint label="审查" info={review.retry} />}
        {estimate.retry && <AiBusyRetryHint label="试算" info={estimate.retry} />}
        {review.error && <p role="alert" className="text-[11.5px] text-red-600">审查暂时不可用：{review.error.message.slice(0, 80)}</p>}
        {estimate.error && <p role="alert" className="text-[11.5px] text-red-600">试算暂时不可用：{estimate.error.message.slice(0, 80)}</p>}

        {tab === "review" && (
          <section className="space-y-2">
            {review.isPending && <p className="flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />正在做规则检查与 AI 归纳…</p>}
            {!review.isPending && !reviewData && (
              <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-center text-[12px] text-zinc-500">
                点击「审查」检查红线、金额档异常、缺失必填项与合同条款。审查约需 10–60 秒。
              </p>
            )}
            {reviewData && (
              <>
                <p className="whitespace-pre-wrap text-[12px] leading-5 text-zinc-800">{reviewData.summary}</p>
                <p className="text-[10px] text-zinc-400">
                  {reviewData.source === "rule+ai" ? "规则 + AI 归纳" : "规则检查（AI 归纳不可用）"}
                  {reviewData.citations.length > 0 && ` · 参考了 ${reviewData.citations.length} 单历史`}
                  {reviewData.degraded && ` · ${reviewData.degraded === "ai" ? "AI 降级" : reviewData.degraded === "embedding" ? "关键词回落" : "知识库为空"}`}
                </p>
                {reviewData.findings.length > 0 && (
                  <ul className="space-y-1">
                    {reviewData.findings.map((finding, index) => (
                      <li key={index} className="flex gap-1.5 text-[11.5px] leading-5">
                        <span aria-hidden className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", SEVERITY_STYLES[finding.severity].dot)} />
                        <span>
                          <span className={cn("mr-1.5 rounded px-1 py-0.5 text-[10px]", SEVERITY_STYLES[finding.severity].badge)}>
                            {SEVERITY_STYLES[finding.severity].label}
                          </span>
                          <span className="text-zinc-400">{AREA_LABELS[finding.area as keyof typeof AREA_LABELS] ?? finding.area} · </span>
                          <span className="text-zinc-700">{finding.message}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {reviewData.citations.length > 0 && (
                  <details className="rounded-lg border border-zinc-100 px-2 py-1.5">
                    <summary className="cursor-pointer text-[11px] text-zinc-500">参考的历史报价（{reviewData.citations.length}）</summary>
                    <div className="mt-1 space-y-0.5">
                      {reviewData.citations.map((citation, index) => (
                        <CitationRow key={citation.docKey} citation={citation} index={index} />
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </section>
        )}

        {tab === "draft" && (
          <section className="space-y-2">
            <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-3 text-[12px] leading-5 text-zinc-500">
              AI 起草入口在「新建报价」页：写下客户需求后由知识库参考历史报价生成草稿建议（带溯源），人工确认后走正常保存流程。
              本页是已保存报价，修订请用「修订报价」。
            </p>
          </section>
        )}

        {tab === "estimate" && (
          <section className="space-y-2">
            {estimate.isPending && <p className="flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />确定性计价完成，AI 正在汇总…</p>}
            {!estimate.isPending && !estimateData && (
              <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-3 text-center text-[12px] text-zinc-500">
                点击「试算说明」生成含税总价、税目构成与同价位历史对照（金额全部来自服务端确定性公式）。
              </p>
            )}
            {estimateData && (
              <>
                <div className="grid grid-cols-2 gap-2 rounded-lg border border-zinc-200 bg-zinc-50/60 p-3">
                  <div>
                    <p className="text-[10px] tracking-[0.08em] text-zinc-500">含税总价</p>
                    <p className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900">¥{estimateData.computation.grandTotal.toLocaleString("zh-CN")}</p>
                  </div>
                  <div>
                    <p className="text-[10px] tracking-[0.08em] text-zinc-500">金额档 / 税额</p>
                    <p className="mt-0.5 text-sm font-medium tabular-nums text-zinc-800">
                      {estimateData.computation.amountBandLabel} · ¥{estimateData.computation.totalTax.toLocaleString("zh-CN")}
                    </p>
                  </div>
                </div>
                {estimateData.computation.taxBreakdown.length > 0 && (
                  <ul className="space-y-0.5">
                    {estimateData.computation.taxBreakdown.map(entry => (
                      <li key={entry.category} className="flex items-center justify-between text-[11.5px] text-zinc-600">
                        <span>{entry.category}</span>
                        <span className="tabular-nums">税率 {entry.ratePct}% · 税额 ¥{(entry.taxCents / 100).toLocaleString("zh-CN")}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {estimateData.narrative && <p className="whitespace-pre-wrap text-[12px] leading-5 text-zinc-800">{estimateData.narrative}</p>}
                <p className="text-[10px] text-zinc-400">
                  金额来自服务端确定性公式{estimateData.degraded && estimateData.degraded !== "empty" && ` · ${estimateData.degraded === "ai" ? "AI 汇总降级" : "检索降级"}`}
                  {estimateData.citations.length > 0 && ` · 对照 ${estimateData.citations.length} 单历史`}
                </p>
                {estimateData.citations.length > 0 && (
                  <details className="rounded-lg border border-zinc-100 px-2 py-1.5">
                    <summary className="cursor-pointer text-[11px] text-zinc-500">对照的历史报价（{estimateData.citations.length}）</summary>
                    <div className="mt-1 space-y-0.5">
                      {estimateData.citations.map((citation, index) => (
                        <CitationRow key={citation.docKey} citation={citation} index={index} />
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
