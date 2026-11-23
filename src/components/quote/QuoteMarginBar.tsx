import { useState } from "react";
import { Check, ChevronDown, Loader2, Percent, Sparkles, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";
import type { OptimizePlan } from "@contracts/builder";

/** 一档折扣的试算结果，用于「折扣比价」；金额均为含税口径。 */
export type DiscountOffer = {
  /** 整单优惠（减免）比例；0 = 原价 */
  offPct: number;
  /** 应付比例，与内部 discountPct 同口径（100 = 原价） */
  payablePct: number;
  totalCents: number;
  profitCents: number;
  marginPct: number;
  belowFloor: boolean;
  missingCost: boolean;
};

type Props = {
  discountPct: number;
  disabled: boolean;
  /** AI 调价请求进行中 */
  busy: boolean;
  /** 明细存在计价错误或缺少角色时为 false，禁用 AI 调价 */
  canOptimize: boolean;
  /** 仅当方案与当前明细一致时才展示，避免展示过期方案 */
  plans: OptimizePlan[] | null;
  /** AI 决策建议（中台 agent 或商汤生成；空串不展示） */
  note: string;
  /** 折扣比价候选；为空时只保留预算定价与 AI 入口 */
  offers: DiscountOffer[];
  onDiscountChange: (pct: number) => void;
  /** 返回空串表示已按预算定价；返回文案表示无法定到该预算。 */
  onApplyBudget: (budgetTotal: number) => string;
  onOptimize: (budgetTotal: number | null) => void;
  onApplyPlan: (plan: OptimizePlan) => void;
};

/** 最多 1 位小数，去掉无意义的 .0：5 / 5.7 / 12.3 */
function pctText(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
}

/** 折扣口语：应付 95% = 9.5 折。 */
function zheText(payablePct: number): string {
  return `${pctText(payablePct / 10)} 折`;
}

/** 比价区金额按整元展示，避免出现 ¥475,770.4 这类噪点。 */
function formatYuan(cents: number): string {
  return formatCents(Math.round(cents / 100) * 100);
}

/** 预算输入支持「80万」「1,200,000」「¥80 万元」等写法；0 与非法值都视为无效。 */
function parseBudget(text: string): number | null {
  const cleaned = text.replace(/[¥￥,，\s]/g, "").replace(/元$/u, "");
  if (!cleaned) return null;
  const isWan = cleaned.endsWith("万");
  const numeric = Number(isWan ? cleaned.slice(0, -1) : cleaned);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return isWan ? numeric * 10_000 : numeric;
}

/**
 * 报价明细表下方的单行控制条（红白灰）：
 * - 只保留一个价格入口「客户目标预算 → 按预算定价」，不再让「整单折扣」和预算两个控件互相打脸。
 * - 当前优惠只显示比例（整单优惠 x% / y 折），金额仍由顶部 QuoteKpiStrip 唯一出口。
 * - 「折扣比价」按需展开：同一套明细试算原价、98/95/90/85 折的含税价与毛利，点「采用」即时生效；
 *   底部保留自定义优惠比例（0% = 原价），语义与财务口径一致，不再用「折扣 100 = 原价」的反向输入。
 * - 所有输入先保留用户文本、回车或失焦再提交，允许清空、小数与「万」单位，不在每次按键时钳值。
 */
export function QuoteMarginBar({ discountPct, disabled, busy, canOptimize, plans, note, offers, onDiscountChange, onApplyBudget, onOptimize, onApplyPlan }: Props) {
  const [budgetDraft, setBudgetDraft] = useState("");
  const [budgetError, setBudgetError] = useState("");
  const [compareOpen, setCompareOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [customError, setCustomError] = useState("");

  const offPct = Math.max(0, 100 - discountPct);
  const budgetValue = parseBudget(budgetDraft);

  function submitBudget() {
    if (budgetValue === null) {
      setBudgetError("请输入大于 0 的客户预算，支持「80万」写法。");
      return;
    }
    const error = onApplyBudget(budgetValue);
    if (error) {
      setBudgetError(error);
      return;
    }
    setBudgetDraft("");
    setBudgetError("");
  }

  function submitCustomDiscount() {
    if (customDraft == null) return;
    const text = customDraft.replace(/[%％\s]/g, "");
    if (!text) {
      setCustomDraft(null);
      setCustomError("");
      return;
    }
    const numeric = Number(text);
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) {
      setCustomError("请输入 0–100 的优惠比例。");
      return;
    }
    if (Math.abs(numeric - offPct) >= 0.05) onDiscountChange(100 - numeric);
    setCustomDraft(null);
    setCustomError("");
  }

  const previewOff = customDraft == null ? offPct : (() => {
    const parsed = Number(customDraft.replace(/[%％\s]/g, ""));
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
  })();

  return (
    <section aria-label="报价定价与折扣比价" className="quote-v3-rise rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
        <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto sm:shrink-0">
          <label htmlFor="quote-target-budget" className="flex shrink-0 items-center gap-1.5 text-xs text-zinc-700">
            <Wallet className="hidden size-3.5 text-zinc-400 sm:block" aria-hidden />
            <span className="font-medium whitespace-nowrap">客户目标预算</span>
          </label>
          <div className="flex h-8 min-w-0 flex-1 items-center rounded-lg border border-zinc-200 bg-white px-2 transition-colors focus-within:border-red-400 sm:flex-none">
            <span aria-hidden className="mr-0.5 text-[11px] text-zinc-400">¥</span>
            <input
              id="quote-target-budget"
              type="text"
              inputMode="decimal"
              aria-label="客户含税预算"
              placeholder="如 80万"
              disabled={disabled}
              value={budgetDraft}
              onFocus={event => event.currentTarget.select()}
              onChange={event => { setBudgetDraft(event.target.value); setBudgetError(""); }}
              onKeyDown={event => {
                if (event.key === "Enter") { event.preventDefault(); submitBudget(); }
                if (event.key === "Escape") { setBudgetDraft(""); setBudgetError(""); }
              }}
              className="h-full w-full min-w-0 bg-transparent text-xs tabular-nums text-zinc-800 outline-none placeholder:text-zinc-400 disabled:opacity-50 sm:w-[7.5rem]"
            />
          </div>
          <Button size="sm" variant="outline" className="h-8 shrink-0 px-2.5 text-xs" disabled={disabled || budgetValue === null} onClick={submitBudget}>按预算定价</Button>
        </div>

        <span aria-hidden className="hidden h-6 w-px shrink-0 bg-zinc-200 lg:block" />

        <p className="min-w-0 truncate text-xs text-zinc-600" aria-live="polite">
          {offPct <= 0.05
            ? "整单按原价"
            : <>整单优惠 <span className="font-medium tabular-nums text-zinc-900">{pctText(offPct)}%</span><span className="ml-1 text-[11px] tabular-nums text-zinc-400">（{zheText(discountPct)}）</span></>}
        </p>

        {/* 折扣比价：按需展开，不把金额常驻在控制条上 */}
        {offers.length > 0 && (
          <Button type="button" size="sm" variant="outline" aria-expanded={compareOpen} aria-controls="quote-discount-compare" className="h-8 shrink-0 px-2.5 text-xs" onClick={() => setCompareOpen(value => !value)}>
            <Percent className="size-3.5 text-zinc-400" aria-hidden />
            折扣比价<ChevronDown className={cn("size-3.5 transition-transform motion-reduce:transition-none", compareOpen && "rotate-180")} />
          </Button>
        )}

        <Button size="sm" variant="outline" className="sm:ml-auto h-8 shrink-0 px-2.5 text-xs" disabled={disabled || busy || !canOptimize} onClick={() => onOptimize(budgetValue)}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5 text-red-600" />}AI 保毛利方案
        </Button>
      </div>

      {budgetError && <p role="alert" className="mt-1.5 text-[11px] leading-4 text-red-600">{budgetError}</p>}

      {compareOpen && offers.length > 0 && (
        <div id="quote-discount-compare" className="mt-2.5 border-t border-zinc-100 pt-2.5" aria-label="折扣比价">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-[11px] font-medium text-zinc-700">同一套明细按不同优惠力度试算<span className="ml-1.5 font-normal text-zinc-400">，点「采用」即时生效</span></p>
            <p className="text-[10px] text-zinc-400">金额为含税口径，毛利率按软件 / 硬件各自红线判断</p>
          </div>
          <div className="grid gap-1.5 md:grid-cols-2 xl:grid-cols-3">
            {offers.map(offer => {
              const current = Math.abs(offer.payablePct - discountPct) < 0.05;
              return (
                <div key={offer.offPct} className={cn("flex items-center justify-between gap-2 rounded-xl border px-3 py-2", current ? "border-red-300 bg-red-50/60" : "border-zinc-200 bg-white")}>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-baseline gap-x-1.5 text-[11px] font-medium text-zinc-900">
                      {offer.offPct === 0 ? "原价" : zheText(offer.payablePct)}
                      <span className="font-normal text-zinc-500">优惠 {pctText(offer.offPct)}%</span>
                    </p>
                    <p className="mt-0.5 truncate text-[11px] tabular-nums text-zinc-600">{formatYuan(offer.totalCents)}<span className="mx-1 text-zinc-300">·</span>毛利 {offer.missingCost ? "待补全" : formatYuan(offer.profitCents)}</p>
                    <p className={cn("truncate text-[10px] tabular-nums", offer.missingCost ? "text-zinc-500" : offer.belowFloor ? "text-red-700" : "text-zinc-500")}>
                      {offer.missingCost ? "成本未配置，暂不判断红线" : `毛利率 ${offer.marginPct.toFixed(1)}% · ${offer.belowFloor ? "低于红线" : "达标"}`}
                    </p>
                  </div>
                  {current ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-medium text-white"><Check className="size-2.5" aria-hidden />当前</span>
                  ) : (
                    <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]" disabled={disabled} onClick={() => onDiscountChange(offer.payablePct)}>采用</Button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-2">
            <label htmlFor="quote-custom-discount" className="text-[11px] font-medium text-zinc-700">自定义优惠</label>
            <div className="flex h-8 items-center rounded-lg border border-zinc-200 bg-white px-2 transition-colors focus-within:border-red-400">
              <input
                id="quote-custom-discount"
                type="text"
                inputMode="decimal"
                aria-label="自定义整单优惠比例"
                disabled={disabled}
                value={customDraft ?? pctText(offPct)}
                onFocus={event => { setCustomDraft(pctText(offPct)); event.currentTarget.select(); }}
                onChange={event => { setCustomDraft(event.target.value); setCustomError(""); }}
                onBlur={submitCustomDiscount}
                onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); submitCustomDiscount(); }
                  if (event.key === "Escape") { setCustomDraft(null); setCustomError(""); }
                }}
                className="h-full w-14 min-w-0 bg-transparent text-right text-xs tabular-nums text-zinc-800 outline-none disabled:opacity-50"
              />
              <span aria-hidden className="ml-0.5 text-[11px] text-zinc-400">%</span>
            </div>
            <span className="text-[10px] tabular-nums text-zinc-500">{previewOff == null ? "0% = 原价，100% = 免费" : previewOff <= 0 ? "0% = 原价" : `= ${zheText(100 - previewOff)}`}</span>
            <span className="ml-auto hidden text-[10px] text-zinc-400 sm:inline">回车或失焦应用</span>
          </div>
          {customError && <p role="alert" className="mt-1.5 text-[11px] leading-4 text-red-600">{customError}</p>}
        </div>
      )}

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

      {plans && note && (
        <div aria-label="AI 决策建议" className="mt-2 flex items-start gap-2 rounded-xl border border-blue-100 bg-blue-50/50 px-3 py-2">
          <Sparkles className="mt-0.5 size-3.5 shrink-0 text-blue-500" aria-hidden />
          <p className="text-[11px] leading-5 text-zinc-700">{note}</p>
        </div>
      )}
    </section>
  );
}
