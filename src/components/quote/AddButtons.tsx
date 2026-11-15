import * as React from "react";
import { Plus } from "lucide-react";

import { cn } from "@/lib/utils";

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
 * 套餐 / 快选入口：图标底盒 + 主文案 + 可选说明（副行）。
 * 桌面按内容宽度排列，移动端占满一行，保证点击区足够大。
 */
export function AddIconButton({
  label,
  hint,
  onClick,
  disabled = false,
  tone = "brand",
  className,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "brand" | "neutral";
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group flex w-full items-center gap-2.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-left shadow-xs transition-colors motion-reduce:transition-none",
        "hover:border-red-200 hover:bg-red-50/40 active:bg-red-50/70",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-1",
        "disabled:pointer-events-none disabled:border-zinc-200 disabled:bg-zinc-50 disabled:opacity-60",
        "sm:w-auto",
        className
      )}
    >
      <AddGlyphChip tone={disabled ? "neutral" : tone} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium leading-5 text-zinc-900">{label}</span>
        {hint && <span className="mt-0.5 block truncate text-[11px] leading-4 text-zinc-500">{hint}</span>}
      </span>
    </button>
  );
}

/**
 * 次级添加入口：虚线条目，权重明显低于套餐按钮，但仍是一个明确的按钮而非裸文字。
 */
export function GhostAddButton({
  label,
  onClick,
  disabled = false,
  className,
}: {
  label: React.ReactNode;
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
        "group inline-flex h-10 items-center gap-2.5 rounded-xl border border-dashed border-zinc-300 bg-white/70 px-3 text-sm font-medium text-zinc-600 transition-colors motion-reduce:transition-none",
        "hover:border-solid hover:border-zinc-400 hover:bg-zinc-50 hover:text-zinc-900 active:bg-zinc-100",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 focus-visible:ring-offset-1",
        "disabled:pointer-events-none disabled:opacity-40",
        className
      )}
    >
      <AddGlyphChip tone="neutral" className="size-5" />
      {label}
    </button>
  );
}

/**
 * 「加入报价单」主按钮：图标 + 文案 + 已选数量，禁用态用灰底并保留数量提示。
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
        className={cn(
          "rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums",
          empty ? "bg-white text-zinc-500 ring-1 ring-zinc-200" : "bg-white/20 text-white"
        )}
      >
        已选 {count}
      </span>
    </button>
  );
}
