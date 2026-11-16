import { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Percent, Sparkles, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";
import type { BuilderSummary, OptimizePlan } from "@contracts/builder";

type Props = {
  summary: BuilderSummary;
  floorPct: number;
  discountPct: number;
  disabled: boolean;
  /** AI 调价请求进行中 */
  busy: boolean;
  /** 明细存在计价错误或缺少角色时为 false，禁用 AI 调价 */
  canOptimize: boolean;
  /** 仅当方案与当前明细一致时才展示，避免展示过期方案 */
  plans: OptimizePlan[] | null;
  onDiscountChange: (pct: number) => void;
  /** 返回空串表示已按预算调整折扣；返回文案表示无法折到该预算。 */
  onReverseBudget: (budgetTotal: number) => string;
  onOptimize: (budgetTotal: number | null) => void;
  onApplyPlan: (plan: OptimizePlan) => void;
};

/**
 * LANE-D：报价明细表正下方的单行横向控制条。
 * 把「整单折扣比例」「客户目标预算反推」「AI 保毛利方案」从第 4 个 Tab 里提出来，
 * 三项操作在同一行完成，右侧常驻当前毛利率与红线状态，避免用户在明细与 Tab 之间来回跳。
 */
export function QuoteMarginBar({ summary, floorPct, discountPct, disabled, busy, canOptimize, plans, onDiscountChange, onReverseBudget, onOptimize, onApplyPlan }: Props) {
  const [budget, setBudget] = useState("");
  const [budgetError, setBudgetError] = useState("");
  const parsedBudget = budget.trim() ? Number(budget) : null;
  const budgetValid = parsedBudget !== null && Number.isFinite(parsedBudget) && parsedBudget >= 0;
  const missingCost = summary.missingCostRates;
  const belowFloor = !missingCost && summary.belowFloor;

  function reverseFromBudget() {
    if (!budgetValid || parsedBudget === null) { setBudgetError("请输入不小于 0 的客户预算。"); return; }
    setBudgetError(onReverseBudget(parsedBudget));
  }

  return (
    <section aria-label="报价保毛利控制条" className="quote-v3-rise rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
        <label className="flex shrink-0 items-center gap-1.5 text-xs text-zinc-700">
          <Percent className="size-3.5 text-zinc-400" aria-hidden />
          <span className="font-medium">整单折扣</span>
          <Input
            aria-label="整单应付比例"
            type="number"
            min={0}
            max={100}
            step={0.1}
            disabled={disabled}
            value={discountPct}
            onChange={event => onDiscountChange(Math.max(0, Math.min(100, Number(event.target.value) || 0)))}
            className="h-8 w-[5.5rem] rounded-lg text-right tabular-nums"
          />
          <span className="text-zinc-400" aria-hidden>%</span>
        </label>

        <span aria-hidden className="hidden h-6 w-px shrink-0 bg-zinc-200 lg:block" />

        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          <label htmlFor="lane-d-budget" className="flex items-center gap-1.5 text-xs text-zinc-700">
            <Wallet className="size-3.5 text-zinc-400" aria-hidden />
            <span className="font-medium">客户目标预算</span>
          </label>
          <Input
            id="lane-d-budget"
            aria-label="客户含税预算"
            type="number"
            min={0}
            disabled={disabled}
            placeholder="含税元"
            value={budget}
            onChange={event => { setBudget(event.target.value); setBudgetError(""); }}
            className="h-8 w-[7.5rem] rounded-lg tabular-nums"
          />
          <Button size="sm" variant="outline" className="h-8 shrink-0 px-2.5 text-xs" disabled={disabled || !budgetValid} onClick={reverseFromBudget}>按预算反推</Button>
        </div>

        <span aria-hidden className="hidden h-6 w-px shrink-0 bg-zinc-200 lg:block" />

        <Button size="sm" variant="outline" className="h-8 shrink-0 px-2.5 text-xs" disabled={disabled || busy || !canOptimize} onClick={() => onOptimize(budgetValid ? parsedBudget : null)}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5 text-red-600" />}AI 保毛利方案
        </Button>

        <div className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px]">
          <span className={cn("tabular-nums", missingCost ? "text-zinc-500" : "font-medium text-zinc-800")}>
            毛利率 {missingCost ? "待补全" : `${summary.marginPct.toFixed(1)}%`}
          </span>
          <span className="text-zinc-400" aria-hidden>·</span>
          <span className="tabular-nums text-zinc-500">红线 ≥ {floorPct}%</span>
          {missingCost ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500"><AlertTriangle className="size-2.5" />成本未配置</span>
          ) : belowFloor ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700"><AlertTriangle className="size-2.5" />低于红线</span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700"><CheckCircle2 className="size-2.5" />达标</span>
          )}
        </div>
      </div>

      {budgetError && <p role="alert" className="mt-1.5 text-[11px] leading-4 text-red-600">{budgetError}</p>}

      {plans && (
        <div aria-label="AI 保毛利方案" className="mt-2.5 grid gap-2 border-t border-zinc-100 pt-2.5 md:grid-cols-3">
          {plans.map(plan => (
            <div key={plan.key} className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50/60 px-2.5 py-1.5">
              <div className="min-w-0">
                <p className="truncate text-[11px] font-medium text-zinc-900">{plan.title}</p>
                <p className="truncate text-[10px] tabular-nums text-zinc-500">
                  {formatCents(plan.grandTotal * 100)} · 毛利率 {plan.marginPct.toFixed(1)}%
                  {plan.meetsFloor ? "" : " · 低于底线"}
                </p>
              </div>
              <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]" disabled={disabled} onClick={() => onApplyPlan(plan)}>采用</Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
