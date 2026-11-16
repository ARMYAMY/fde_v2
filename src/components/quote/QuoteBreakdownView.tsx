import { useState } from "react";
import type { QuoteBreakdown } from "@contracts/quote";
import { clientQuoteLines, type PresentationMode } from "@contracts/quoteExport";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";
import { QUOTE_LINE_CATEGORY_LABELS as categoryLabel } from "@/components/quote/labels";

type Props = {
  breakdown: QuoteBreakdown;
  compact?: boolean;
  alwaysShowExplanations?: boolean;
  presentationMode?: PresentationMode;
  customerView?: boolean;
};

export function QuoteBreakdownView({ breakdown, compact, alwaysShowExplanations, presentationMode = "man_day", customerView = false }: Props) {
  const { totals, flags, warnings } = breakdown;
  const lines = clientQuoteLines(breakdown, presentationMode);
  const [showDetails, setShowDetails] = useState(false);
  const showExplanation = !compact && (showDetails || Boolean(alwaysShowExplanations));

  return (
    <div className="space-y-4">
      <div className={cn("divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200/80 bg-white print:hidden", !compact && "sm:hidden")}>
        {lines.map(line => (
          <div key={line.key} className="space-y-2 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><p className="break-words text-sm font-medium text-zinc-800">{line.label}</p><p className="mt-1 text-xs text-zinc-500">{categoryLabel[line.category]}{line.informational ? " · 仅说明，不计入合计" : ""}</p></div>
              <span className={cn("shrink-0 text-sm font-semibold tabular-nums", line.amountCents < 0 ? "text-emerald-700" : "text-zinc-900", line.informational && "text-zinc-500")}>{formatCents(line.amountCents)}</span>
            </div>
            <p className="text-xs text-zinc-500">计价工作量：{line.workload}</p>
            {showExplanation && <p className="break-words text-xs leading-5 text-zinc-600">计价依据：{line.explanation}</p>}
          </div>
        ))}
      </div>
      <div className={cn("overflow-x-auto rounded-xl border border-zinc-200/80", compact ? "hidden print:block" : "hidden sm:block print:block")}>
        <table className="w-full min-w-[420px] text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50/80 text-left text-[11px] uppercase tracking-[0.08em] text-zinc-500">
            <tr>
              <th className="px-3 py-2 font-medium">项目</th>
              <th className="px-3 py-2 text-right font-medium">数量</th>
              <th className="px-3 py-2 text-right font-medium">金额</th>
              {showExplanation && <th className="px-3 py-2 font-medium">计价依据</th>}
            </tr>
          </thead>
          <tbody>
            {lines.map(line => (
              <tr key={line.key} className="border-t border-zinc-100 align-top transition-colors hover:bg-zinc-50/50">
                <td className="px-3 py-2">
                  <div className="font-medium text-zinc-800">{line.label}</div>
                  <div className="mt-0.5 text-[11px] text-zinc-500">
                    {categoryLabel[line.category]}
                    {line.informational ? "（仅说明，不计入合计）" : ""}
                  </div>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-zinc-600">
                  {line.workload}
                </td>
                <td
                  className={cn(
                    "px-3 py-2 text-right tabular-nums",
                    line.amountCents < 0 ? "text-emerald-700" : "text-zinc-900",
                    line.informational && "text-zinc-500"
                  )}
                >
                  {formatCents(line.amountCents)}
                </td>
                {showExplanation && (
                  <td className="max-w-72 px-3 py-2 text-[11px] leading-relaxed text-zinc-500">
                    <span>{line.explanation}</span>
                    <span className="mt-1 block font-mono text-[10px] text-zinc-300">{line.ruleRef}</span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!compact && (
        <button
          type="button"
          onClick={() => setShowDetails(value => !value)}
          aria-expanded={showDetails}
          className="rounded text-sm font-medium text-red-700 underline underline-offset-4 hover:text-red-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600 print:hidden"
        >
          {showDetails ? "收起计价依据" : "查看每行计价依据"}
        </button>
      )}

      {!customerView && warnings.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 print:hidden">
          {warnings.map(warning => <p key={warning}>• {warning}</p>)}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 rounded-lg bg-zinc-50 p-3 text-xs text-zinc-500">
          <Row
            label={breakdown.config.mode === "project" ? "项目小计" : "订阅费原价"}
            value={formatCents(
              breakdown.config.mode === "project" ? totals.subtotalCents : totals.recurringGrossCents
            )}
          />
          {breakdown.config.mode !== "project" && (
            <Row label="一次性费用" value={formatCents(totals.oneTimeGrossCents)} />
          )}
          <Row label="小计" value={formatCents(totals.subtotalCents)} />
          <Row
            label="折扣合计"
            value={totals.discountCents > 0 ? `-${formatCents(totals.discountCents).slice(1)}` : formatCents(0)}
          />
          <Row
            label={breakdown.config.taxMode === "inclusive" ? "其中税额（含税）" : "增值税"}
            value={formatCents(totals.taxCents)}
          />
        </div>
        <div className="flex flex-col justify-center rounded-xl border border-zinc-200/80 bg-zinc-50/50 px-4 py-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-500">报价合计</p>
          <p className="mt-1.5 text-[30px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-zinc-900">
            {formatCents(totals.totalCents)}
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">
            价目表 v{breakdown.priceBookVersion} ·{" "}
            {breakdown.config.mode === "project"
              ? "交付服务报价"
              : `${breakdown.config.termMonths} 个月`}{" "}
            · {breakdown.config.taxMode === "inclusive" ? "含税" : "未税"}
          </p>
          {!customerView && flags.requiresApproval && (
            <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-700 print:hidden">
              人工折扣超过 {flags.approvalThresholdPercent}% 折扣提醒阈值，请核对折扣
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span>{label}</span>
      <span className="tabular-nums text-zinc-700">{value}</span>
    </div>
  );
}
