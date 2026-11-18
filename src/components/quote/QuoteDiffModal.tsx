import { useEffect, useMemo, useState } from "react";
import { GitCompareArrows, X } from "lucide-react";
import type { QuoteBreakdown } from "@contracts/quote";
import { QUOTE_DIFF_STATUS_LABELS, diffQuoteBreakdowns, summarizeQuoteDiff, type QuoteDiffStatus } from "@contracts/quoteDiff";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";

type RevisionLike = {
  revisionNo: number;
  breakdownJson: QuoteBreakdown;
  changeNote?: string | null;
};

type Props = {
  revisions: RevisionLike[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const STATUS_CLASS: Record<QuoteDiffStatus, string> = {
  added: "bg-emerald-50 text-emerald-700",
  removed: "bg-rose-50 text-rose-700",
  modified: "bg-amber-50 text-amber-700",
  unchanged: "bg-zinc-100 text-zinc-600",
};

function SummaryCard({ label, base, target, format }: { label: string; base: number | null; target: number | null; format: (value: number) => string }) {
  if (base == null || target == null) {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white p-3">
        <p className="text-xs text-zinc-500">{label}</p>
        <p className="mt-1 text-sm text-zinc-500">数据不足</p>
      </div>
    );
  }
  const delta = target - base;
  const tone = delta === 0 ? "text-zinc-600" : delta > 0 ? "text-emerald-700" : "text-rose-700";
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-3">
      <p className="text-xs text-zinc-500">{label}</p>
      <p className="mt-1 text-sm font-semibold tabular-nums text-zinc-900">{format(target)}</p>
      <p className="mt-0.5 text-[11px] tabular-nums text-zinc-500">基准 {format(base)}</p>
      <p className={cn("text-[11px] tabular-nums", tone)}>
        较基准 {delta > 0 ? "+" : ""}{format(delta)}
      </p>
    </div>
  );
}

export function QuoteDiffModal({ revisions, open, onOpenChange }: Props) {
  const sorted = useMemo(() => [...revisions].sort((a, b) => a.revisionNo - b.revisionNo), [revisions]);
  const [baseNo, setBaseNo] = useState<number | null>(sorted.length > 1 ? sorted[sorted.length - 2].revisionNo : (sorted[0]?.revisionNo ?? null));
  const [targetNo, setTargetNo] = useState<number | null>(sorted.length > 0 ? sorted[sorted.length - 1].revisionNo : null);

  const base = sorted.find(item => item.revisionNo === baseNo);
  const target = sorted.find(item => item.revisionNo === targetNo);
  const rows = useMemo(() => diffQuoteBreakdowns(base?.breakdownJson, target?.breakdownJson), [base, target]);
  const summary = useMemo(() => summarizeQuoteDiff(base?.breakdownJson, target?.breakdownJson), [base, target]);
  const changedCount = rows.filter(row => row.status !== "unchanged").length;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4 backdrop-blur-xs print:hidden" role="dialog" aria-modal="true">
      <div className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <GitCompareArrows className="size-3.5" strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <h3 className="text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">报价版本并排 Diff 对比</h3>
              <p className="mt-0.5 text-[12px] leading-5 text-zinc-500">对比两个历史修订版本的条目增减、金额与毛利变化</p>
            </div>
          </div>
          <button type="button" onClick={() => onOpenChange(false)} className="shrink-0 rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700" aria-label="关闭对比">
            <X className="size-4" aria-hidden />
          </button>
        </header>

        <div className="space-y-4 border-b border-zinc-200 bg-white p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-zinc-500">
              基准版本 (Base)
              <select
                className="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                value={baseNo ?? ""}
                onChange={event => setBaseNo(Number(event.target.value))}
              >
                {sorted.map(item => (
                  <option key={item.revisionNo} value={item.revisionNo}>v{item.revisionNo}{item.changeNote ? ` · ${item.changeNote}` : ""}</option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-zinc-500">
              对比版本 (Target)
              <select
                className="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                value={targetNo ?? ""}
                onChange={event => setTargetNo(Number(event.target.value))}
              >
                {sorted.map(item => (
                  <option key={item.revisionNo} value={item.revisionNo}>v{item.revisionNo}{item.changeNote ? ` · ${item.changeNote}` : ""}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <SummaryCard label="含税总价" base={summary.totalCents.base} target={summary.totalCents.target} format={formatCents} />
            <SummaryCard label="内部成本" base={summary.internalCostCents.base} target={summary.internalCostCents.target} format={formatCents} />
            <SummaryCard label="毛利率" base={summary.marginPercent.base} target={summary.marginPercent.target} format={(value: number) => `${value.toFixed(1)}%`} />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {rows.length === 0 ? (
            <p className="text-sm text-zinc-500">请选择两个不同的修订版本进行对比。</p>
          ) : (
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-xs font-medium text-zinc-500">
                  <th className="py-2 pr-3">状态</th>
                  <th className="py-2 px-3">条目名称</th>
                  <th className="py-2 px-3 text-right">基准版本</th>
                  <th className="py-2 px-3 text-right">对比版本</th>
                  <th className="py-2 pl-3 text-right">金额差</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {rows.map(row => (
                  <tr key={row.key} className={cn(row.status === "removed" && "opacity-70")}>
                    <td className="py-2 pr-3">
                      <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium", STATUS_CLASS[row.status])}>
                        {QUOTE_DIFF_STATUS_LABELS[row.status]}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-zinc-800">{row.targetLabel ?? row.baseLabel}</td>
                    <td className="py-2 px-3 text-right tabular-nums text-zinc-600">{row.baseAmountCents != null ? formatCents(row.baseAmountCents) : "—"}</td>
                    <td className="py-2 px-3 text-right tabular-nums text-zinc-900">{row.targetAmountCents != null ? formatCents(row.targetAmountCents) : "—"}</td>
                    <td className={cn("py-2 pl-3 text-right tabular-nums", row.deltaCents === 0 ? "text-zinc-500" : row.deltaCents > 0 ? "text-emerald-700" : "text-rose-700")}>
                      {row.deltaCents > 0 ? "+" : ""}{formatCents(row.deltaCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-3 text-xs text-zinc-500">共 {rows.length} 行对比，其中 {changedCount} 行发生变化。</p>
        </div>
      </div>
    </div>
  );
}
