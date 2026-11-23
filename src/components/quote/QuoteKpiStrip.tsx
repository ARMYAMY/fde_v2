import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check } from "lucide-react";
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
  /** 弹窗内滚动（如「修改报价」）时关闭吸顶，避免跟随滚动遮挡明细。 */
  sticky?: boolean;
};

/** 尊重 prefers-reduced-motion：需要减动效时直接显示最终值。 */
function prefersReducedMotion(): boolean {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

/** 数字滚动：rAF 驱动、400ms 内完成、结束后精确落值；不阻塞输入。 */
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
    // 减少动效、后台标签页或窗口未聚焦时直接落最终值：避免 rAF / timer 被浏览器节流后金额停在旧值。
    if (prefersReducedMotion() || document.visibilityState === "hidden" || !document.hasFocus()) {
      fromRef.current = target;
      setDisplay(format(target));
      return;
    }
    const startedAt = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / 400));
      const eased = 1 - Math.pow(1 - progress, 3);
      if (progress >= 1) {
        fromRef.current = target;
        setDisplay(format(target));
        return;
      }
      setDisplay(format(from + (target - from) * eased));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    // 兜底：窗口被遮挡/后台节流时 rAF 可能停摆，450ms 后强制落最终值，避免金额停在旧值。
    const settle = setTimeout(() => { fromRef.current = target; setDisplay(format(target)); }, 450);
    return () => { clearTimeout(settle); if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); fromRef.current = target; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return display;
}

const centsFormatter = (value: number) => formatCents(Math.round(value));

/**
 * 新建报价页核心指标条（红白灰）：
 * - 未滚动：四卡（对外含税总价 / 内部成本 / 预估毛利额 / 综合毛利率）。
 * - 一旦滚过标题区，吸顶态收敛成一行摘要（含税、成本、毛利、毛利率 + 达标），
 *   槽位高度固定，避免收起时下方明细跳动。
 * 明细任一行或整单折扣变化时由 BuilderPanel 传入新的 summary，数字实时联动。
 */
export function QuoteKpiStrip({ summary, discountPct, effortDays, itemCount, floorPct, hardwareFloorPct, sticky = true }: Props) {
  const marginPct = summary.marginPct;
  const missingCost = summary.missingCostRates;
  const belowFloor = !missingCost && summary.belowFloor;
  const barWidth = Math.max(0, Math.min(100, marginPct));
  const totalDisplay = useCountUp(summary.totals.totalCents, centsFormatter);
  const costDisplay = useCountUp(summary.totals.costCents, centsFormatter);
  const profitDisplay = useCountUp(summary.totals.grossProfitCents, centsFormatter);
  const marginDisplay = useCountUp(missingCost ? 0 : marginPct, value => (missingCost ? "—" : `${value.toFixed(1)}%`));
  const [compact, setCompact] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!sticky) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      entries => { const entry = entries[0]; if (entry) setCompact(!entry.isIntersecting); },
      { rootMargin: "-57px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [sticky]);

  const card = "min-w-0 rounded-xl border border-zinc-200/80 bg-white p-3.5 shadow-xs";
  const badge = missingCost ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600"><AlertTriangle className="size-2.5" aria-hidden />成本未配置</span>
  ) : belowFloor ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700"><AlertTriangle className="size-2.5" aria-hidden />低于红线</span>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600"><Check className="size-2.5" aria-hidden />达标</span>
  );

  return (
    <>
      {sticky && <div ref={sentinelRef} aria-hidden className="h-px w-full" />}
      <section
        aria-label="报价金额与毛利监控"
        className={cn(
          "quote-v3-rise z-20 -mx-2 rounded-xl bg-zinc-100/95 px-2 py-2 backdrop-blur-sm",
          sticky && "sticky top-[57px]",
        )}
      >
        {compact && sticky ? (
          <div className="flex items-center gap-3 overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-3 py-1.5 shadow-xs lg:px-4">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-[10px] text-zinc-500">含税</span>
              <span aria-label="预估含税总价" className="truncate text-[15px] font-semibold tabular-nums text-zinc-900">{totalDisplay}</span>
            </div>
            <div className="hidden min-w-0 items-baseline gap-1.5 sm:flex">
              <span className="shrink-0 text-[10px] text-zinc-500">成本</span>
              <span aria-label="内部成本" className={cn("truncate text-[13px] font-medium tabular-nums", missingCost ? "text-zinc-500" : "text-zinc-700")}>{missingCost ? "待补全" : costDisplay}</span>
            </div>
            <div className="hidden min-w-0 items-baseline gap-1.5 sm:flex">
              <span className="shrink-0 text-[10px] text-zinc-500">毛利</span>
              <span aria-label="预估毛利额" className={cn("truncate text-[13px] font-medium tabular-nums", missingCost ? "text-zinc-500" : belowFloor ? "text-red-700" : "text-zinc-700")}>{missingCost ? "—" : profitDisplay}</span>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <span aria-label="综合毛利率" className={cn("text-[13px] font-semibold tabular-nums", missingCost ? "text-zinc-500" : belowFloor ? "text-red-700" : "text-zinc-900")}>{marginDisplay}</span>
              {badge}
              <span role="img" aria-label={`当前毛利率 ${missingCost ? "待补全" : `${marginPct.toFixed(1)}%`}，团队红线 ${floorPct}%`} className="relative hidden h-1 w-14 overflow-hidden rounded-full bg-zinc-100 lg:block">
                <span className={cn("block h-full rounded-full", belowFloor ? "bg-red-700" : "bg-red-600")} style={{ width: `${missingCost ? 0 : barWidth}%` }} />
              </span>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {/* 主指标：对外含税总价（正红数字层级最高） */}
            <div className={card}>
              <p className="truncate text-[10px] font-medium tracking-wide text-zinc-700">对外含税总价</p>
              <p aria-label="预估含税总价" className="mt-1.5 h-7 truncate text-[21px] font-semibold leading-7 tracking-[-0.02em] tabular-nums text-zinc-900">{totalDisplay}</p>
              <p className="mt-1 truncate text-[10px] tabular-nums text-zinc-500">未税 {formatCents(summary.totals.revenueCents)} · 税 {formatCents(summary.totals.taxCents)} · {itemCount} 项</p>
            </div>

            <div className={card}>
              <p className="truncate text-[10px] font-medium tracking-wide text-zinc-500">内部成本</p>
              <p aria-label="内部成本" className={cn("mt-1.5 h-7 truncate text-lg font-semibold leading-7 tracking-[-0.02em] tabular-nums", missingCost ? "text-zinc-500" : "text-zinc-900")}>{missingCost ? "待补全" : costDisplay}</p>
              <p className="mt-1 truncate text-[10px] tabular-nums text-zinc-500">折合 {Math.round(effortDays * 100) / 100} 人天 · 附加税 {formatCents(summary.totals.surchargeCents)}</p>
            </div>

            <div className={card}>
              <p className="truncate text-[10px] font-medium tracking-wide text-zinc-500">预估毛利额</p>
              <p aria-label="预估毛利额" className={cn("mt-1.5 h-7 truncate text-lg font-semibold leading-7 tracking-[-0.02em] tabular-nums", missingCost ? "text-zinc-500" : belowFloor ? "text-red-700" : "text-zinc-900")}>{missingCost ? "—" : profitDisplay}</p>
              <p className="mt-1 truncate text-[10px] tabular-nums text-zinc-500">未税原价 {formatCents(summary.totals.listRevenueCents)} · {discountPct >= 99.95 ? "未优惠" : `整单优惠 ${Math.round((100 - discountPct) * 10) / 10}%`}{summary.totals.rebateCents > 0 ? ` · 退税 ${formatCents(summary.totals.rebateCents)}` : ""}</p>
            </div>

            {/* 综合毛利率 + 进度条（红线刻度保留语义，颜色统一红/灰） */}
            <div className={card}>
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-[10px] font-medium tracking-wide text-zinc-500">综合毛利率</p>
                {badge}
              </div>
              <p aria-label="综合毛利率" className={cn("mt-1.5 h-7 truncate text-lg font-semibold leading-7 tracking-[-0.02em] tabular-nums", missingCost ? "text-zinc-500" : belowFloor ? "text-red-700" : "text-zinc-900")}>{marginDisplay}</p>
              <div role="img" aria-label={`当前毛利率 ${missingCost ? "待补全" : `${marginPct.toFixed(1)}%`}，团队红线 ${floorPct}%`} className="relative mt-1.5 h-1.5 w-full rounded-full bg-zinc-100">
                <div className={cn("quote-v3-gauge-fill h-full rounded-full", belowFloor ? "bg-red-700" : "bg-red-600")} style={{ width: `${missingCost ? 0 : barWidth}%` }} />
                <span aria-hidden className="absolute -top-0.5 bottom-[-2px] w-[2px] rounded-full bg-zinc-500" style={{ left: `${Math.max(0, Math.min(100, floorPct))}%` }} title={`软件/服务毛利红线 ${floorPct}%`} />
                {hardwareFloorPct != null && <span aria-hidden className="absolute -top-0.5 bottom-[-2px] w-px rounded-full bg-zinc-400" style={{ left: `${Math.max(0, Math.min(100, hardwareFloorPct))}%` }} title={`硬件毛利红线 ${hardwareFloorPct}%`} />}
              </div>
              <p className="mt-1 truncate text-[10px] tabular-nums text-zinc-500">红线 ≥ 软件 {floorPct}%{hardwareFloorPct != null ? ` · 硬件 ${hardwareFloorPct}%` : ""}{summary.hardwareRevenue > 0 && summary.hardwareMarginPct != null ? ` · 硬件毛利 ${summary.hardwareMarginPct.toFixed(1)}%` : ""}</p>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
