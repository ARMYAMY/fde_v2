import { BrainCircuit, Loader2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useRetryingAiMutation } from "@/hooks/useRetryingAiMutation";
import { AiBusyRetryHint } from "@/components/quote/AiBusyRetryHint";
import { OpenjiuwenHistorySection } from "@/components/quote/OpenjiuwenKbPanel";

type ReviewData = {
  source: "rule" | "rule+ai";
  findings: Array<{ severity: "blocker" | "warning" | "info"; area: string; message: string }>;
  summary: string;
  citations: unknown[];
  degraded?: string;
  latencyMs?: number;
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

/**
 * 报价详情页「发送前检查」：规则检查结论 + 该客户历史参考，合成一张卡。
 * 长文 AI 归纳与「问一问」都收进「报价参谋」，这里只留可执行的待补项与可点开的证据。
 * 审查结论不落库；金额与红线按服务端确定性规则计算。
 */
export function OpenjiuwenKbActionsPanel({ quoteId }: { quoteId: number }) {
  // 防御式访问：测试桩可能没有 openjiuwenKb 命名空间，缺省视为未启用。
  const kb = (trpc as {
    openjiuwenKb?: {
      review: { useMutation: () => LooseMutation & { mutateAsync?: (input: { quoteId: number }) => Promise<{ enabled: boolean; data: unknown }> } };
      status: { useQuery: (input: undefined, opts?: unknown) => { data: { enabled: boolean } | undefined } };
    };
  }).openjiuwenKb;
  // busy 时自动重试（限次指数退避），重试期间由 AiBusyRetryHint 提示，不闪中间错误。
  const review = useRetryingAiMutation<{ quoteId: number }, { enabled: boolean; data: unknown }>(
    kb?.review.useMutation() ?? NO_MUTATION
  );
  const status = kb?.status.useQuery(undefined, { retry: false, staleTime: 5 * 60_000 }) ?? { data: undefined };
  if (status.data && !status.data.enabled) return null;
  if (!kb) return null;

  function runReview() {
    if (review.isPending || !review.mutate) return;
    review.mutate({ quoteId });
  }

  const reviewData = review.data?.enabled ? (review.data.data as ReviewData | null) : null;
  const findings = reviewData?.findings ?? [];
  const blockerCount = findings.filter(finding => finding.severity === "blocker").length;
  const warningCount = findings.filter(finding => finding.severity === "warning").length;
  const verdict = reviewData
    ? blockerCount > 0
      ? { label: `暂缓发送 · ${blockerCount} 项阻断`, className: "bg-red-50 text-red-700" }
      : warningCount > 0
        ? { label: `${warningCount} 项待补`, className: "bg-amber-50 text-amber-700" }
        : { label: "未发现待补项", className: "bg-emerald-50 text-emerald-700" }
    : null;

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <BrainCircuit className="h-4 w-4 text-zinc-500" aria-hidden />
          发送前检查
          {verdict && (
            <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-normal", verdict.className)}>
              {verdict.label}
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2.5 text-[12px]"
            disabled={review.isPending || !review.mutate}
            onClick={runReview}
          >
            {review.isPending ? <Loader2 className="mr-1 size-3.5 animate-spin" aria-hidden /> : null}
            {reviewData ? "重新检查" : "开始检查"}
          </Button>
          {!reviewData && !review.isPending && (
            <span className="text-[11.5px] leading-5 text-zinc-500">
              红线、金额档、折扣阈值、完整性（付款条件/联系人）与合同条款，约 10–60 秒。
            </span>
          )}
        </div>

        {review.retry && <AiBusyRetryHint label="检查" info={review.retry} />}
        {review.error && <p role="alert" className="text-[11.5px] text-red-600">检查暂时不可用：{review.error.message.slice(0, 80)}</p>}

        {review.isPending && (
          <p className="flex items-center gap-1.5 text-xs text-zinc-500">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            正在做规则检查与 AI 归纳…
          </p>
        )}

        {!review.isPending && reviewData && findings.length === 0 && (
          <p className="text-[11.5px] leading-5 text-emerald-700">规则检查未发现待补项，可按流程提交审批或发送。</p>
        )}

        {!review.isPending && findings.length > 0 && (
          <ul className="space-y-1">
            {findings.map((finding, index) => (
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

        {reviewData && (
          <p className="text-[10px] text-zinc-400">
            {reviewData.source === "rule+ai" ? "规则 + AI 归纳" : "规则检查（AI 归纳不可用）"}
            {reviewData.citations.length > 0 && ` · 参考了 ${reviewData.citations.length} 单历史`}
            {reviewData.degraded === "ai" ? " · AI 降级" : reviewData.degraded === "embedding" ? " · 关键词回落" : ""}
          </p>
        )}

        <div className="border-t border-zinc-100 pt-3">
          <OpenjiuwenHistorySection quoteId={quoteId} />
        </div>

        <p className="text-[10px] leading-4 text-zinc-400">
          金额与红线按服务端规则计算；检查结果只作建议，不写入知识库。要追问这单的价、毛利或下一步，用页头的「报价参谋」。
        </p>
      </CardContent>
    </Card>
  );
}
