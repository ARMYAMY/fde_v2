import * as React from "react";
import { Plus } from "lucide-react";

import { cn } from "@/lib/utils";
import { ItemCountGlyph } from "@/components/quote/QuickBundleArtwork";

/**
 * 统一的线性加号图标：lucide `Plus`，24×24 viewBox，stroke 2，默认渲染 16px（小尺寸底盒内收为 14px）。
 * 所有「+ 新增 / 加入」入口共用它，避免同一页面出现大小与线宽不一的加号。
 */
export function PlusGlyph({ className }: { className?: string }) {
  return <Plus aria-hidden className={cn("size-4 shrink-0", className)} strokeWidth={2} />;
}

/**
 * 图标底盒：给加号一个统一的设计容器（24px 方盒、圆角、细描边），
 * 让图标与文案形成「图标 + 主文案」的稳定节奏，而不是把加号当成文字前缀。
 */
export function AddGlyphChip({
  tone = "brand",
  className,
  children = <PlusGlyph className="size-3.5" />,
}: {
  tone?: "brand" | "neutral";
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-md ring-1 transition-colors motion-reduce:transition-none",
        tone === "brand"
          ? "bg-red-50 text-red-600 ring-red-100 group-hover:bg-red-600 group-hover:text-white group-hover:ring-red-600"
          : "bg-zinc-100 text-zinc-500 ring-zinc-200 group-hover:bg-white group-hover:text-zinc-700 group-hover:ring-zinc-300",
        className
      )}
    >
      {children}
    </span>
  );
}

/**
 * 套餐 / 快选入口（常用服务快捷模板卡）：
 * 左侧语义 SVG 图形底盒 + 主文案 + 交付明细副行 + 右侧圆形加号；
 * 悬浮时整卡轻抬升、红色光晕淡入、加号旋成品牌红实心圆，进入时按序上浮。
 * 动效全部走 CSS transition / quote-quick-* 类，reduced-motion 与打印已守卫。
 */
export function AddIconButton({
  label,
  hint,
  icon,
  onClick,
  disabled = false,
  className,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group relative flex w-full items-center gap-3 overflow-hidden rounded-xl border border-zinc-200 bg-white p-3 text-left",
        "shadow-[0_1px_2px_rgba(24,24,27,0.04)] transition-[transform,box-shadow,border-color,background-color] duration-200 ease-out",
        "hover:-translate-y-0.5 hover:border-red-200 hover:bg-white hover:shadow-[0_10px_24px_-14px_rgba(220,38,38,0.45),0_2px_6px_rgba(24,24,27,0.05)]",
        "active:translate-y-0 active:bg-red-50/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-1",
        "motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:translate-y-0",
        "disabled:pointer-events-none disabled:border-zinc-200 disabled:bg-zinc-50 disabled:opacity-60",
        className
      )}
    >
      {/* 角部红光晕：悬浮时淡入，不参与布局与打印 */}
      <span
        aria-hidden
        className="pointer-events-none absolute -right-9 -top-11 size-24 rounded-full bg-[radial-gradient(circle,rgba(220,38,38,0.16),rgba(220,38,38,0)_70%)] opacity-0 transition-opacity duration-300 ease-out group-hover:opacity-100 motion-reduce:transition-none print:hidden"
      />
      {/* 顶部一条红色高光：悬浮时出现 */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-red-500/70 to-transparent opacity-0 transition-opacity duration-300 ease-out group-hover:opacity-100 motion-reduce:transition-none print:hidden"
      />
      <span
        className={cn(
          "relative grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-red-50 to-white text-red-600",
          "ring-1 ring-red-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]",
          "transition-[box-shadow,background-color,transform] duration-200 ease-out",
          "group-hover:scale-[1.03] group-hover:shadow-[0_4px_10px_-4px_rgba(220,38,38,0.35)] group-hover:ring-red-200 motion-reduce:transition-none motion-reduce:group-hover:scale-100"
        )}
      >
        {icon ?? <PlusGlyph className="size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold leading-5 tracking-tight text-zinc-900">{label}</span>
        {hint && (
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-zinc-500">
            <ItemCountGlyph className="size-3 shrink-0 text-red-300 transition-colors group-hover:text-red-400 motion-reduce:transition-none" />
            <span className="truncate">{hint}</span>
          </span>
        )}
      </span>
      <span
        aria-hidden
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-full border border-zinc-300 bg-white text-zinc-500",
          "transition-[background-color,border-color,color,transform] duration-200 ease-out",
          "group-hover:rotate-90 group-hover:border-red-600 group-hover:bg-red-600 group-hover:text-white",
          "motion-reduce:transition-none motion-reduce:group-hover:rotate-0"
        )}
      >
        <PlusGlyph className="size-3.5" />
      </span>
    </button>
  );
}

/**
 * 次级添加入口：与快捷模板卡同尺寸的虚线条目卡，权重明显低于套餐卡。
 * 悬浮时虚线转实线、底盒填品牌红、加号旋转 90°，与主卡形成同一套微交互语言。
 */
export function GhostAddButton({
  label,
  hint,
  onClick,
  disabled = false,
  className,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group relative flex w-full items-center gap-3 overflow-hidden rounded-xl border border-dashed border-zinc-300 bg-white/80 p-3 text-left",
        "transition-[transform,box-shadow,border-color,background-color] duration-200 ease-out",
        "hover:-translate-y-0.5 hover:border-solid hover:border-red-300 hover:bg-red-50/30 hover:shadow-[0_10px_24px_-16px_rgba(220,38,38,0.35)]",
        "active:translate-y-0 active:bg-red-50/60",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-1",
        "motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:translate-y-0",
        "disabled:pointer-events-none disabled:opacity-40",
        className
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-10 shrink-0 place-items-center rounded-xl border border-dashed border-zinc-300 bg-white/80 text-zinc-400",
          "transition-[background-color,border-color,color,transform] duration-200 ease-out",
          "group-hover:border-solid group-hover:border-red-600 group-hover:bg-red-600 group-hover:text-white motion-reduce:transition-none"
        )}
      >
        <PlusGlyph className="size-4 transition-transform duration-200 ease-out group-hover:rotate-90 motion-reduce:transition-none motion-reduce:group-hover:rotate-0" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium leading-5 text-zinc-600 transition-colors group-hover:text-red-700 motion-reduce:transition-none">
          {label}
        </span>
        {hint && <span className="mt-0.5 block truncate text-[11px] leading-4 text-zinc-400 transition-colors group-hover:text-red-500/90 motion-reduce:transition-none">{hint}</span>}
      </span>
    </button>
  );
}

/**
 * 「加入报价单」主按钮：图标 + 文案 + 已选数量，禁用态用灰底并保留数量提示。
 * 已选数量变化时做一次轻弹跳（quote-count-pop），reduced-motion 下由 CSS 守卫关闭。
 */
export function AssembleButton({
  count,
  onClick,
  className,
  label = "把勾选的服务加入报价单",
}: {
  count: number;
  onClick: () => void;
  className?: string;
  label?: string;
}) {
  const empty = count === 0;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={empty}
      aria-label={label}
      className={cn(
        "group inline-flex h-9 items-center justify-center gap-2 rounded-lg px-2.5 text-xs font-medium transition-colors motion-reduce:transition-none",
        empty
          ? "cursor-default bg-zinc-100 text-zinc-500"
          : "bg-red-600 text-white shadow-xs hover:bg-red-700 active:bg-red-800",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-1",
        className
      )}
    >
      <AddGlyphChip
        tone={empty ? "neutral" : "brand"}
        className={cn("size-5", !empty && "bg-white/15 text-white ring-white/25 group-hover:bg-white group-hover:text-red-600", empty && "bg-zinc-200 text-zinc-400 ring-zinc-300")}
      />
      <span className="whitespace-nowrap">{label}</span>
      <span
        key={count}
        className={cn(
          "quote-count-pop rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums",
          empty ? "bg-white text-zinc-500 ring-1 ring-zinc-200" : "bg-white/20 text-white"
        )}
      >
        已选 {count}
      </span>
    </button>
  );
}
