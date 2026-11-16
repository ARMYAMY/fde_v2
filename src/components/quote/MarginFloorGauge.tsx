import { cn } from "@/lib/utils";

type Props = {
  marginPercent: number | null | undefined;
  floorPercent: number;
  className?: string;
};

/**
 * 毛利率健康度游标 + 红线刻度尺。
 * 横向色阶条表示当前综合毛利率，红色竖线（#kpi-margin-floor-marker）标出团队毛利红线位置。
 */
export function MarginFloorGauge({ marginPercent, floorPercent, className }: Props) {
  const clamp = (value: number) => Math.max(0, Math.min(100, value));
  const hasMargin = typeof marginPercent === "number" && Number.isFinite(marginPercent);
  const margin = hasMargin ? clamp(marginPercent) : 0;
  const floor = clamp(floorPercent);
  const healthy = hasMargin && margin >= floor;
  const floorColor = "text-red-600";
  const barColor = !hasMargin
    ? "bg-zinc-300"
    : healthy
      ? "bg-emerald-500"
      : margin >= floor - 5
        ? "bg-amber-500"
        : "bg-rose-500";
  const statusLabel = !hasMargin
    ? "成本待补全"
    : healthy
      ? "达标"
      : "低于红线";

  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-500">综合毛利率</span>
        <span
          className={cn(
            "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
            !hasMargin
              ? "bg-zinc-100 text-zinc-600"
              : healthy
                ? "bg-emerald-50 text-emerald-700"
                : "bg-rose-50 text-rose-700"
          )}
        >
          {hasMargin ? `${marginPercent!.toFixed(1)}%` : "—"} · {statusLabel}
        </span>
      </div>
      <div className="relative h-1.5 w-full overflow-visible rounded-full bg-zinc-200 print:bg-zinc-100">
        <div
          className={cn("h-full rounded-full transition-all", barColor)}
          style={{ width: `${hasMargin ? margin : 0}%` }}
          aria-hidden="true"
        />
        <div
          id="kpi-margin-floor-marker"
          className={cn("absolute -top-1 bottom-0 w-0.5 bg-red-600", floorColor)}
          style={{ left: `${floor}%` }}
          title={`毛利红线 ${floor}%`}
          aria-label={`毛利红线 ${floor}%`}
        />
      </div>
      <div className="flex items-center justify-between text-[11px] text-zinc-500">
        <span>0%</span>
        <span>红线刻度 ≥ {floor.toFixed(1)}%</span>
        <span>100%</span>
      </div>
    </div>
  );
}
