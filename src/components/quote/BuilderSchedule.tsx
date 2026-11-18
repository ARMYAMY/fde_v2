import { RotateCcw } from "lucide-react";
import { normalizeParallel, type SchedulePlan } from "@contracts/builderSchedule";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  plan: SchedulePlan;
  disabled?: boolean;
  hasStaffingChanges: boolean;
  onStaffingChange: (itemId: string, people: number) => void;
  onReset: () => void;
};

/** 逐项人力试算与同尺度时间轴，投入状态由工作台持有以支持收起后继续调整。 */
export function BuilderSchedule({ plan, disabled, hasStaffingChanges, onStaffingChange, onReset }: Props) {
  if (plan.bars.length === 0) {
    return <p className="py-5 text-center text-xs text-zinc-500">当前明细没有需要测算工期的人力工作项。</p>;
  }
  const peakPeople = Math.max(...plan.bars.map(bar => bar.people));
  const tickCount = Math.min(5, plan.spanDays);
  const ticks = Array.from({ length: tickCount }, (_, index) => ({
    position: tickCount > 1 ? index / (tickCount - 1) : 0,
    day: tickCount > 1 ? Math.round((plan.spanDays - 1) * index / (tickCount - 1)) + 1 : 1,
  }));

  return (
    <section aria-label="工期测算" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-zinc-50/60 px-4 py-3">
        <dl className="grid w-full grid-cols-3 gap-3 sm:w-auto sm:flex-1 sm:gap-8">
          <div>
            <dt className="text-[10px] leading-4 text-zinc-500">总工作量</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums text-zinc-900"><output aria-label="排期总工作量">{plan.totalEffortDays}</output><span className="mt-0.5 block text-[10px] font-normal text-zinc-500 sm:ml-1 sm:mt-0 sm:inline sm:text-[11px]">人天</span></dd>
          </div>
          <div>
            <dt className="text-[10px] leading-4 text-zinc-500">顺序工期</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums text-zinc-900"><output aria-label="测算总工期">{plan.spanDays}</output><span className="mt-0.5 block text-[10px] font-normal text-zinc-500 sm:ml-1 sm:mt-0 sm:inline sm:text-[11px]">工作日</span></dd>
          </div>
          <div>
            <dt className="text-[10px] leading-4 text-zinc-500">单项最高投入</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums text-zinc-900">{peakPeople}<span className="mt-0.5 block text-[10px] font-normal text-zinc-500 sm:ml-1 sm:mt-0 sm:inline sm:text-[11px]">人</span></dd>
          </div>
        </dl>
        {hasStaffingChanges && <Button type="button" size="sm" variant="ghost" onClick={onReset} disabled={disabled} className="ml-auto h-7 px-2 text-[11px] text-zinc-500">
          <RotateCcw className="size-3" aria-hidden />恢复默认
        </Button>}
      </div>
      <div className="space-y-1 text-xs leading-5 text-zinc-500">
        <p>按明细顺序逐项开展，每项投入人数可单独调整。</p>
        <p className="text-[11px] text-zinc-400">1 人天 = 1 人工作 1 天。每项工期按「人天 ÷ 该项人数」向上取整；驻场按约定周期。</p>
      </div>

      <div className="hidden items-end gap-4 border-b border-zinc-200 pb-2 text-[10px] text-zinc-400 lg:grid lg:grid-cols-[minmax(0,1fr)_14rem_minmax(0,1.5fr)]">
        <span>工作项 / 角色</span>
        <div className="grid grid-cols-3 gap-2 text-center"><span>工作量</span><span>投入人数</span><span>占用工作日</span></div>
        <div>
          <span className="mb-1.5 block">工作日时间轴</span>
          <div className="flex justify-between tabular-nums">{ticks.map(tick => <span key={tick.day}>{tick.day}</span>)}</div>
        </div>
      </div>
      <ol className="contract-stagger divide-y divide-zinc-100">
        {plan.bars.map((bar, index) => (
          <li key={bar.id} data-schedule-row={bar.id} data-start-day={bar.startDay + 1} data-stage-days={bar.stageDays} className="grid min-w-0 items-center gap-x-4 gap-y-3 py-3 first:pt-0 lg:grid-cols-[minmax(0,1fr)_14rem_minmax(0,1.5fr)]">
            <div className="min-w-0">
              <p className="break-words text-xs font-medium leading-5 text-zinc-800">{bar.name}</p>
              <p className="mt-0.5 truncate text-[10px] leading-4 text-zinc-400" title={bar.roleName}>{bar.roleName}{bar.staffingFixed && " · 驻场约定"}</p>
            </div>
            <div className="grid grid-cols-3 items-center gap-2 text-center text-xs tabular-nums text-zinc-700">
              <div><span className="mb-1 block text-[10px] text-zinc-400 lg:hidden">工作量</span>{bar.effortDays}<span className="ml-0.5 text-[10px] text-zinc-400">人天</span></div>
              <div>
                <span className="mb-1 block text-[10px] text-zinc-400 lg:hidden">投入人数</span>
                {bar.staffingFixed ? <span title="人数取自驻场报价约定">{bar.people}<span className="ml-1 text-[10px] text-zinc-400">人</span></span> : (
                  <div className="flex items-center justify-center gap-1">
                    <Input aria-label={`第 ${index + 1} 项排期人数`} type="number" min={1} max={20} step={1} value={bar.people} disabled={disabled}
                      onChange={event => onStaffingChange(bar.id, normalizeParallel(Number(event.target.value)))} className="h-8 w-14 rounded-lg px-1.5 text-center text-xs tabular-nums" />
                    <span className="text-[10px] text-zinc-400">人</span>
                  </div>
                )}
              </div>
              <div><span className="mb-1 block text-[10px] text-zinc-400 lg:hidden">占用工作日</span><output aria-label={`第 ${index + 1} 项测算工作日`} className="font-medium text-zinc-900">{bar.stageDays}</output><span className="ml-0.5 text-[10px] text-zinc-400">天</span></div>
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-right text-[10px] tabular-nums text-zinc-400">第 {bar.startDay + 1}–{bar.startDay + bar.stageDays} 工作日</p>
              <svg viewBox="0 0 1000 24" preserveAspectRatio="none" className="block h-6 w-full" role="img" aria-label={`${bar.name}，第 ${bar.startDay + 1} 至 ${bar.startDay + bar.stageDays} 工作日`}>
                {ticks.map(tick => <line key={tick.day} x1={tick.position * 1000} x2={tick.position * 1000} y1="0" y2="24" className="stroke-zinc-200" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />)}
                <rect x={bar.leftPct * 10} y="5" width={bar.widthPct * 10} height="14" rx="3" className="fill-red-500" />
              </svg>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
