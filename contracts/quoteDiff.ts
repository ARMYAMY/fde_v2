import { stableStringify, type QuoteBreakdown, type QuoteLine } from "./quote";

export type QuoteDiffStatus = "added" | "removed" | "modified" | "unchanged";

export type QuoteDiffRow = {
  key: string;
  status: QuoteDiffStatus;
  baseLabel?: string;
  targetLabel?: string;
  baseAmountCents?: number;
  targetAmountCents?: number;
  deltaCents: number;
};

export type QuoteDiffSummary = {
  totalCents: { base: number | null; target: number | null; deltaCents: number | null };
  internalCostCents: { base: number | null; target: number | null; deltaCents: number | null };
  marginPercent: { base: number | null; target: number | null; delta: number | null };
};

function buildLineMap(breakdown: QuoteBreakdown) {
  const map = new Map<string, QuoteLine>();
  breakdown.lines.forEach(line => {
    if (!line.informational) map.set(line.key, line);
  });
  return map;
}

/** 两个修订版本的逐行差异：新增 / 删除 / 调整 / 未变。 */
export function diffQuoteBreakdowns(base?: QuoteBreakdown, target?: QuoteBreakdown): QuoteDiffRow[] {
  if (!base || !target) return [];
  const baseMap = buildLineMap(base);
  const targetMap = buildLineMap(target);
  const keys = Array.from(new Set([...baseMap.keys(), ...targetMap.keys()]));
  return keys.map(key => {
    const inBase = baseMap.get(key);
    const inTarget = targetMap.get(key);
    if (inBase && inTarget) {
      return {
        key,
        status: stableStringify(inBase) === stableStringify(inTarget) ? "unchanged" : "modified",
        baseLabel: inBase.label,
        targetLabel: inTarget.label,
        baseAmountCents: inBase.amountCents,
        targetAmountCents: inTarget.amountCents,
        deltaCents: inTarget.amountCents - inBase.amountCents,
      };
    }
    if (inTarget) {
      return { key, status: "added", targetLabel: inTarget.label, targetAmountCents: inTarget.amountCents, deltaCents: inTarget.amountCents };
    }
    return { key, status: "removed", baseLabel: inBase!.label, baseAmountCents: inBase!.amountCents, deltaCents: -inBase!.amountCents };
  });
}

/** 总价、内部成本与毛利率的版本间变化。 */
export function summarizeQuoteDiff(base?: QuoteBreakdown, target?: QuoteBreakdown): QuoteDiffSummary {
  const totalBase = base?.totals.totalCents ?? null;
  const totalTarget = target?.totals.totalCents ?? null;
  const costBase = base?.projectSummary?.internalCostCents ?? null;
  const costTarget = target?.projectSummary?.internalCostCents ?? null;
  const marginBase = base?.projectSummary?.marginPercent ?? null;
  const marginTarget = target?.projectSummary?.marginPercent ?? null;
  return {
    totalCents: { base: totalBase, target: totalTarget, deltaCents: totalBase != null && totalTarget != null ? totalTarget - totalBase : null },
    internalCostCents: { base: costBase, target: costTarget, deltaCents: costBase != null && costTarget != null ? costTarget - costBase : null },
    marginPercent: { base: marginBase, target: marginTarget, delta: marginBase != null && marginTarget != null ? Math.round((marginTarget - marginBase) * 100) / 100 : null },
  };
}

export const QUOTE_DIFF_STATUS_LABELS: Record<QuoteDiffStatus, string> = {
  added: "新增",
  removed: "删除",
  modified: "调整",
  unchanged: "未变",
};
