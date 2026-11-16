/**
 * 报价模块视觉层：线性 SVG 图标统一规格。
 *
 * 全模块共用 lucide-react 线性图标，本文件给出三个规格的包装：
 * - XS = 12px（徽标内小图标、inline 提示）
 * - SM = 14px（按钮/行内次级图标，正文 13–14px 的搭档）
 * - MD = 16px（主导航、按钮主图标）
 * 线宽统一 1.75：介于 lucide 默认 2（24 网格下 16px 渲染偏粗）与 1.5（小尺寸发虚）之间，
 * 在 12–16px 渲染尺寸下笔画视觉粗细一致（16px 下 1.17px、12px 下 0.875px）。
 * 已有 AddButtons.PlusGlyph 的 strokeWidth=2 属既有约定（加号特殊：粗一档更醒目），不动。
 *
 * 注意：不替换任何组件的数据流，仅提供统一包装；各页面按需渐进接入。
 */
import type { LucideIcon } from "lucide-react";

export type QuoteIconGlyph = LucideIcon;

/** 包装一个图标为模块统一规格。用法：makeQuoteIcon(Sparkles) 得到固定 props 的组件。 */
export function makeQuoteIcon(icon: QuoteIconGlyph, size: "xs" | "sm" | "md" = "sm") {
  const sizeClass = size === "xs" ? "size-3" : size === "sm" ? "size-3.5" : "size-4";
  const IconComponent = icon;
  return function QuoteIcon({ className }: { className?: string }) {
    return (
      <IconComponent
        aria-hidden
        className={sizeClass + (className ? " " + className : "")}
        strokeWidth={1.75}
      />
    );
  };
}

/**
 * 图标底盒：14px 图标放进 24px 圆角方盒，中性默认、品牌 tone 可选。
 * 与 AddButtons.AddGlyphChip 同族规格（size-6 盒 + ring-1），供非「加号」类入口复用，
 * 保持「图标 + 文案」节奏一致。
 */
export function IconChip({
  icon: Icon,
  tone = "neutral",
  className,
}: {
  icon: QuoteIconGlyph;
  tone?: "brand" | "neutral";
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={
        "inline-flex size-6 shrink-0 items-center justify-center rounded-md ring-1 transition-colors motion-reduce:transition-none " +
        (tone === "brand"
          ? "bg-red-50 text-red-600 ring-red-100 "
          : "bg-zinc-100 text-zinc-500 ring-zinc-200 ") +
        (className ?? "")
      }
    >
      <Icon aria-hidden className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}
