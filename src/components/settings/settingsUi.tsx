import type { ComponentType, ReactNode } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { AiChecks } from "@contracts/aiService";
import { cn } from "@/lib/utils";

/** AI 中台设置卡共用样式：红白灰体系（ui_design_style），所有设置分区只从这里取样式。 */
export const settingsInputClass =
  "w-full rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm text-zinc-800 placeholder:text-zinc-400 outline-none transition-colors focus:border-red-300 focus:ring-2 focus:ring-red-100 disabled:opacity-60";
export const settingsPrimaryButton =
  "inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-red-700 active:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";
export const settingsOutlineButton =
  "inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 shadow-xs hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";
export const settingsDangerButton =
  "inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";

/** 设置页主卡：一条链路/一组配置一张卡；卡内分区不再套卡。 */
export const settingsCardClass =
  "quote-v3-rise overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-xs";
/** 卡头右侧「更多」：低频操作统一收进下拉菜单。 */
export const settingsMoreButtonClass =
  "inline-flex size-9 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-500 shadow-xs transition-colors hover:bg-zinc-50 hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50";
/** 卡内分区右侧的轻量文字操作（复制 / 导入 / 编辑 / 取消编辑）。 */
export const settingsTextActionClass =
  "text-[11px] font-medium text-zinc-500 transition-colors hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200";

export type SettingsBadgeTone = "ok" | "warning" | "error" | "neutral";

const BADGE_TONE: Record<SettingsBadgeTone, string> = {
  // 红白灰体系：正常用中性灰，问题一律品牌红，不再引入绿/橙。
  ok: "bg-zinc-50 border-zinc-200 text-zinc-700",
  warning: "bg-red-50 border-red-200 text-red-700",
  error: "bg-red-50 border-red-300 text-red-700",
  neutral: "bg-zinc-50 border-zinc-200 text-zinc-600",
};

/** 链路状态徽标：对接页与设置页共用同一套状态语义。 */
export function SettingsStatusBadge({ tone, text }: { tone: SettingsBadgeTone; text: string }) {
  return (
    <span className={cn("rounded-full border px-3 py-1 text-xs font-medium", BADGE_TONE[tone])}>{text}</span>
  );
}

/** 检测结果行：文本 / 录音两项，通过绿勾、未通过或待验证黄叹号（lucide，不用 emoji）。 */
export function AiChecksStrip({ checks }: { checks: AiChecks }) {
  const items = [
    { label: "文本", check: checks.text },
    { label: "录音", check: checks.audio },
  ];
  return (
    <div className="space-y-1.5">
      {items.map(({ label, check }) => {
        const passed = check.state === "passed";
        return (
          <p key={label} className={cn("flex items-start gap-1.5 text-xs leading-5", passed ? "text-zinc-700" : "text-red-700")}>
            {passed
              ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden />
              : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />}
            <span>{label}：{check.message}</span>
          </p>
        );
      })}
    </div>
  );
}

/** 卡内分区标题：一张卡只保留一个图标位，卡内分区不再重复红图标块；右侧可放低频文字操作。 */
export function SettingsSectionHeading({ title, note, action }: { title: string; note?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <div className="min-w-0">
        <h3 className="text-[13px] font-semibold text-zinc-900">{title}</h3>
        {note && <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">{note}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** 分区标题：图标位统一品牌红浅底（ui_design_style）。 */
export function SettingsSectionTitle({ icon: Icon, title, note }: { icon: ComponentType<{ className?: string }>; title: string; note: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-8 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
        <Icon className="size-4" />
      </span>
      <div>
        <h3 className="text-[13px] font-semibold text-zinc-900">{title}</h3>
        <p className="text-[11px] leading-4 text-zinc-500">{note}</p>
      </div>
    </div>
  );
}
