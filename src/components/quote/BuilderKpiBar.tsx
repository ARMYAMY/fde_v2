import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { BuilderSummary } from "@contracts/builder";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";

type Props = {
  summary: BuilderSummary;
  discountPct: number;
  effortDays: number;
  itemCount: number;
  floorPct: number;
  hardwareFloorPct?: number;
};

/** 尊重 prefers-reduced-motion：需要减动效时直接显示最终值。 */
function prefersReducedMotion(): boolean {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

/** 数字滚动：rAF 驱动、400ms 内完成、结束后精确落值；reduced-motion 下直接显示最终值，不阻塞输入。 */
function useCountUp(target: number, format: (value: number) => string): string {
  const [display, setDisplay] = useState(() => format(target));
  const fromRef = useRef(target);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    if (from === target || !Number.isFinite(target) || !Number.isFinite(from)) {
      fromRef.current = target;
      setDisplay(format(target));
      return;
    }
    if (prefersReducedMotion()) {
      fromRef.current = target;
      setDisplay(format(target));
      return;
    }
    const startedAt = performance.now();
    const duration = 400;
    const tick = (now: number) => {
      // 测试环境与个别浏览器会给 rAF 回调传 0 或回退时间戳，钳制到 [0,1] 避免外推出天价中间值。
      const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
      const eased = 1 - Math.pow(1 - progress, 3);
      const value = from + (target - from) * eased;
      if (progress >= 1) {
        fromRef.current = target;
        setDisplay(format(target));
        return;
      }
      setDisplay(format(value));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); fromRef.current = target; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return display;
}

const centsFormatter = (value: number) => formatCents(Math.round(value));

/** 报价金额与毛利监控 v3：对外含税总价为主指标（视觉最强），成本/毛利次之，毛利率卡保留红线刻度语义。 */
export function BuilderKpiBar({ summary, discountPct, effortDays, itemCount, floorPct, hardwareFloorPct }: Props) {
  const marginPct = summary.marginPct;
  const missingCost = summary.missingCostRates;
  const belowFloor = !missingCost && summary.belowFloor;
  const marginTone = missingCost ? "text-zinc-500" : belowFloor ? "text-rose-600" : "text-emerald-600";
  const barWidth = Math.max(0, Math.min(100, marginPct));
  const totalDisplay = useCountUp(summary.totals.totalCents, centsFormatter);
  const costDisplay = useCountUp(summary.totals.costCents, centsFormatter);
  const profitDisplay = useCountUp(summary.totals.grossProfitCents, centsFormatter);
  const marginDisplay = useCountUp(
    missingCost ? 0 : marginPct,
    (value) => (missingCost ? "—" : `${value.toFixed(1)}%`)
  );

  return (
    <section aria-label="报价金额与毛利监控" className="quote-v3-rise z-20 -mx-1 border-b border-zinc-200/60 bg-zinc-50/95 px-1 py-2.5 backdrop-blur-sm md:sticky md:top-[57px]">
      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {/* 主指标：对外含税总价 */}
        <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
          <div className="flex items-center gap-1.5">
            <span aria-hidden className="h-2.5 w-[3px] rounded-full bg-red-600" />
            <p className="text-[10px] font-medium tracking-wide text-zinc-700">对外含税总价</p>
          </div>
          <p aria-label="预估含税总价" className="mt-1 h-7 text-[22px] font-semibold leading-7 tracking-[-0.02em] text-zinc-900 tabular-nums">{totalDisplay}</p>
          <p className="mt-0.5 text-[10px] tabular-nums text-zinc-500">未税 {formatCents(summary.totals.revenueCents)} · 税 {formatCents(summary.totals.taxCents)} · {itemCount} 项</p>
        </div>

        <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
          <p className="text-[10px] font-medium tracking-wide text-zinc-500">内部成本</p>
          <p aria-label="内部成本" className={cn("mt-1 h-7 text-lg font-semibold leading-7 tracking-[-0.02em] tabular-nums", missingCost ? "text-zinc-500" : "text-zinc-900")}>{missingCost ? "待补全" : costDisplay}</p>
          <p className="mt-0.5 text-[10px] tabular-nums text-zinc-500">折合 {Math.round(effortDays * 100) / 100} 人天 · 附加税 {formatCents(summary.totals.surchargeCents)}</p>
        </div>

        <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
          <p className="text-[10px] font-medium tracking-wide text-zinc-500">预估毛利额</p>
          <p aria-label="预估毛利额" className={cn("mt-1 h-7 text-lg font-semibold leading-7 tracking-[-0.02em] tabular-nums", missingCost ? "text-zinc-500" : belowFloor ? "text-rose-600" : "text-zinc-900")}>{missingCost ? "—" : profitDisplay}</p>
          <p className="mt-0.5 text-[10px] tabular-nums text-zinc-500">原价 {formatCents(summary.totals.listRevenueCents)} · 应付 {discountPct}%{summary.totals.rebateCents > 0 ? ` · 退税 ${formatCents(summary.totals.rebateCents)}` : ""}</p>
        </div>

        {/* 毛利率卡：保留红线刻度语义，视觉更精致 */}
        <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-medium tracking-wide text-zinc-500">综合毛利率</p>
            {missingCost ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500"><AlertTriangle className="size-2.5" />成本未配置</span>
            ) : belowFloor ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700"><AlertTriangle className="size-2.5" />低于红线</span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700"><CheckCircle2 className="size-2.5" />达标</span>
            )}
          </div>
          <p aria-label="综合毛利率" className={cn("mt-1 h-7 text-lg font-semibold leading-7 tracking-[-0.02em] tabular-nums", marginTone)}>{marginDisplay}</p>
          <div role="img" aria-label={`当前毛利率 ${missingCost ? "待补全" : `${marginPct.toFixed(1)}%`}，团队红线 ${floorPct}%`} className="relative mt-1 h-1.5 w-full rounded-full bg-zinc-100">
            <div className={cn("quote-v3-gauge-fill h-full rounded-full", belowFloor ? "bg-rose-500" : "bg-emerald-500")} style={{ width: `${missingCost ? 0 : barWidth}%` }} />
            <span aria-hidden className="absolute -top-0.5 bottom-[-2px] w-[2px] rounded-full bg-red-600" style={{ left: `${Math.max(0, Math.min(100, floorPct))}%` }} title={`软件/服务毛利红线 ${floorPct}%`} />
            {hardwareFloorPct != null && <span aria-hidden className="absolute -top-0.5 bottom-[-2px] w-[2px] rounded-full bg-amber-600" style={{ left: `${Math.max(0, Math.min(100, hardwareFloorPct))}%` }} title={`硬件毛利红线 ${hardwareFloorPct}%`} />}
          </div>
          <p className="mt-1 text-[10px] tabular-nums text-zinc-500">红线 ≥ 软件 {floorPct}%<span aria-hidden className="ml-1 inline-block h-2 w-[2px] translate-y-[2px] rounded-full bg-red-600" />{hardwareFloorPct != null ? <> · 硬件 {hardwareFloorPct}%<span aria-hidden className="ml-1 inline-block h-2 w-[2px] translate-y-[2px] rounded-full bg-amber-600" /></> : null}</p>
          {!missingCost && summary.hardwareRevenue > 0 && summary.hardwareMarginPct != null && <p className={cn("text-[10px] tabular-nums", summary.buckets.hardware.belowFloor ? "font-medium text-rose-600" : "text-zinc-500")}>硬件毛利 {summary.hardwareMarginPct.toFixed(1)}%</p>}
          {!missingCost && summary.serviceRevenue > 0 && summary.serviceMarginPct != null && <p className={cn("text-[10px] tabular-nums", summary.buckets.software.belowFloor ? "font-medium text-rose-600" : "text-zinc-500")}>软件/服务毛利 {summary.serviceMarginPct.toFixed(1)}%</p>}
        </div>
      </div>
    </section>
  );
}
