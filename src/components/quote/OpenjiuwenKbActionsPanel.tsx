import { useState } from "react";
import { ClipboardCheck, Loader2, Sparkles } from "lucide-react";
import { Link } from "react-router";
import type { KbReviewFinding } from "../../../api/services/openjiuwenKbActions";
import { trpc } from "@/providers/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useRetryingAiMutation } from "@/hooks/useRetryingAiMutation";
import { AiBusyRetryHint } from "@/components/quote/AiBusyRetryHint";
import { OpenjiuwenHistorySection } from "@/components/quote/OpenjiuwenKbPanel";

const SEVERITY_LABELS = { blocker: "阻断", warning: "待补", info: "提示" } as const;

export function OpenjiuwenKbActionsPanel({ quoteId, findings }: { quoteId: number; findings: KbReviewFinding[] }) {
  const [historyOpen, setHistoryOpen] = useState(false);

  return (
    <Card id="quote-preflight" tabIndex={-1} className="scroll-mt-6 print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <ClipboardCheck className="size-4 text-zinc-500" aria-hidden />
          发送前检查
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {findings.length ? (
          <ul className="space-y-1">
            {findings.map(finding => (
              <li key={finding.message} className="flex items-baseline gap-2 text-xs leading-5 text-zinc-700">
                <span className={finding.severity === "blocker" ? "shrink-0 font-medium text-red-700" : "shrink-0 text-zinc-500"}>
                  {SEVERITY_LABELS[finding.severity]}
                </span>
                <span>{finding.message}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-zinc-600">规则检查未发现待补项。</p>
        )}
        <details className="border-t border-zinc-100 pt-2" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
          <summary className="w-fit cursor-pointer text-xs text-zinc-600">历史参考</summary>
          {historyOpen && <OpenjiuwenHistorySection quoteId={quoteId} showLabel={false} className="pt-2" />}
        </details>
      </CardContent>
    </Card>
  );
}

export function QuoteReviewSummary({ quoteId }: { quoteId: number }) {
  const review = useRetryingAiMutation(trpc.openjiuwenKb.summarizeReview.useMutation());
  const summary = review.data?.data;

  return (
    <section aria-label="发送前检查归纳" className="mx-4 mt-4 space-y-2 rounded-xl border border-zinc-200 px-3 py-2.5">
      <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs" disabled={review.isPending || !review.mutate} onClick={() => review.mutate?.({ quoteId })}>
        {review.isPending ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <Sparkles className="size-3.5" aria-hidden />}
        {review.isPending ? "正在归纳…" : summary ? "重新生成 AI 归纳" : "生成 AI 归纳"}
      </Button>
      {review.retry && <AiBusyRetryHint label="AI 归纳" info={review.retry} />}
      {review.error && <p role="alert" className="text-xs text-red-700">AI 归纳暂时不可用，请查看发送前检查。</p>}
      {review.data && !review.data.enabled && <p role="status" className="text-xs text-zinc-600">AI 归纳暂未启用，请查看发送前检查。</p>}
      {!review.isPending && !review.error && summary && (
        <div className="space-y-2 text-xs leading-5 text-zinc-700" aria-live="polite">
          <p className="whitespace-pre-wrap break-words">{summary.summary}</p>
          {summary.citations.length > 0 && (
            <ol aria-label="归纳引用" className="list-inside list-decimal space-y-0.5 text-zinc-600">
              {summary.citations.map(citation => {
                const to = citation.contractId ? `/contracts/${citation.contractId}` : citation.quoteId ? `/quotes/${citation.quoteId}` : null;
                const label = citation.contractNo ?? citation.quoteNo ?? citation.title;
                return <li key={citation.docKey}>{to ? <Link className="underline underline-offset-2" to={to}>{label}</Link> : label}</li>;
              })}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
