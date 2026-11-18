import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type QuoteDialogTone = "brand" | "danger" | "neutral";

/** 图标底盒：品牌红 / 危险红 / 中性灰，统一 28px 圆角方盒 + hairline ring。 */
const TONE_CLASS: Record<QuoteDialogTone, string> = {
  brand: "bg-red-50 text-red-600 ring-red-100",
  danger: "bg-rose-50 text-rose-600 ring-rose-100",
  neutral: "bg-zinc-100 text-zinc-500 ring-zinc-200",
};

/**
 * 合同 / 审批 / 报价相关弹窗的统一外框：
 * 红白灰、16px 圆角、白底、克制的投影；关闭按钮的低调层级也与页面一致。
 */
export function QuoteDialogContent({ className, ...props }: ComponentProps<typeof DialogContent>) {
  return (
    <DialogContent
      className={cn(
        "gap-5 rounded-2xl border-zinc-200 bg-white p-5 shadow-[0_24px_64px_-32px_rgba(24,24,27,0.45)] sm:p-6",
        "[&>button[data-slot=dialog-close]]:right-5 [&>button[data-slot=dialog-close]]:top-5 [&>button[data-slot=dialog-close]]:rounded-lg [&>button[data-slot=dialog-close]]:p-1.5 [&>button[data-slot=dialog-close]]:opacity-100 [&>button[data-slot=dialog-close]]:text-zinc-400 [&>button[data-slot=dialog-close]]:transition-colors [&>button[data-slot=dialog-close]]:data-[state=open]:bg-transparent [&>button[data-slot=dialog-close]]:data-[state=open]:text-zinc-400 [&>button[data-slot=dialog-close]]:hover:bg-zinc-100 [&>button[data-slot=dialog-close]]:hover:text-zinc-700",
        className,
      )}
      {...props}
    />
  );
}

/**
 * 统一弹窗抬头：品牌红图标底盒 + 16px 标题 + 12px 说明。
 * 说明在桌面端与标题文字左对齐（28px 图标 + 10px 间距）。
 */
export function QuoteDialogHeader({
  icon: Icon,
  tone = "brand",
  title,
  description,
  badge,
  className,
}: {
  icon?: LucideIcon;
  tone?: QuoteDialogTone;
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  className?: string;
}) {
  return (
    <DialogHeader className={cn("gap-2", className)}>
      <DialogTitle className="flex flex-wrap items-center gap-2.5 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">
        {Icon && (
          <span
            aria-hidden
            className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg ring-1", TONE_CLASS[tone])}
          >
            <Icon className="size-3.5" strokeWidth={1.75} />
          </span>
        )}
        {title}
        {badge}
      </DialogTitle>
      {description && (
        <DialogDescription
          className={cn("text-[12px] leading-5 text-zinc-500", Icon && "sm:pl-[38px]")}
        >
          {description}
        </DialogDescription>
      )}
    </DialogHeader>
  );
}

/** 统一弹窗底部：细分隔线 + 取消在左、主操作在右；移动端按钮等宽堆叠。 */
export function QuoteDialogFooter({ className, ...props }: ComponentProps<typeof DialogFooter>) {
  return (
    <DialogFooter
      className={cn("mt-1 flex-col gap-2 border-t border-zinc-100 pt-4 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}
