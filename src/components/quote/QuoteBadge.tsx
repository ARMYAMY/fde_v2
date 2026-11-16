import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { QuoteStatus } from "@contracts/quote";

/**
 * 报价模块状态徽标（badge）统一组件。
 *
 * 规格（见 docs/报价模块视觉规范-v4.md）：
 * - 尺寸两档：sm（轻状态条、表内行）text-[11px] px-2.5 py-0.5；md（页头、标题旁）text-xs px-2.5 py-1
 * - 结构：统一 rounded-full + 可选 6px 状态点 + 前置图标（12px, strokeWidth 1.75）
 * - 色彩：zinc/red 体系下状态色只做「底色 50 + 文字 700 + ring 200」一层浅描边，
 *   与既有 quoteStatusClass（无 ring 的同色系）兼容：默认直接沿用 quoteStatusClass 输出类
 * - 状态点：中性状态不用点，进行中状态用呼吸点（quote-v4-dot），终态静态点
 *
 * 本组件只做视觉包装：不改变任何状态语义、不引入新状态。
 */

const STATUS_DOT: Partial<Record<QuoteStatus, "pulse" | "static" | "none">> = {
  draft: "static",
  pending_approval: "pulse",
  sent: "pulse",
  accepted: "static",
  rejected: "static",
  expired: "static",
  archived: "none",
};

const DOT_COLOR: Record<string, string> = {
  draft: "bg-zinc-400",
  pending_approval: "bg-amber-500",
  sent: "bg-blue-500",
  accepted: "bg-emerald-500",
  rejected: "bg-red-500",
  expired: "bg-zinc-400",
};

type Size = "sm" | "md";

/** 状态徽标：点 + 文案（省图标，避免徽标过重）。 */
export function QuoteStatusBadge({
  status,
  label,
  size = "sm",
  className,
}: {
  status: QuoteStatus | string;
  label: string;
  size?: Size;
  className?: string;
}) {
  const dot = STATUS_DOT[status as QuoteStatus] ?? "none";
  const dotColor = DOT_COLOR[status] ?? "bg-zinc-400";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full font-medium",
        size === "md" ? "px-2.5 py-1 text-xs" : "px-2.5 py-0.5 text-[11px]",
        className
      )}
    >
      {dot !== "none" && (
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            dotColor,
            dot === "pulse" && "quote-v4-dot"
          )}
        />
      )}
      {label}
    </span>
  );
}

/**
 * 通用信息徽标：图标 + 文案的轻量胶囊。
 * 用途：版本号、价目表信息、红线/审批提示等非状态语义的短标签。
 */
export function QuoteInfoBadge({
  icon: Icon,
  children,
  tone = "neutral",
  size = "sm",
  className,
}: {
  icon?: LucideIcon;
  children: ReactNode;
  tone?: "neutral" | "brand" | "warn" | "ok";
  size?: Size;
  className?: string;
}) {
  const tones: Record<string, string> = {
    neutral: "bg-zinc-100 text-zinc-600",
    brand: "bg-red-50 text-red-700 ring-1 ring-red-100",
    warn: "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
    ok: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full",
        size === "md" ? "px-2.5 py-1 text-xs" : "px-2.5 py-0.5 text-[11px]",
        tones[tone],
        className
      )}
    >
      {Icon && <Icon aria-hidden className="size-3" strokeWidth={1.75} />}
      {children}
    </span>
  );
}
