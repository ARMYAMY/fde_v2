import { useEffect, useRef } from "react";
import { CheckCircle2, X } from "lucide-react";

type Props = {
  /** 价目表版本已变时给出更明确的提示。 */
  priceBookChanged?: boolean;
  onDismiss: () => void;
  /** 自动消失时长，默认 3 秒。 */
  durationMs?: number;
};

/**
 * LANE-A · 「已恢复未保存报价」Toast：右上角浮层、3 秒自动消失，不再占用页面纵向高度。
 * 纯白卡片 + hairline 描边，图标统一中性灰（不再用刺眼绿色圆点）。
 */
export function QuoteRestoredToast({ priceBookChanged = false, onDismiss, durationMs = 3000 }: Props) {
  const dismissed = useRef(false);
  const dismiss = () => { if (!dismissed.current) { dismissed.current = true; onDismiss(); } };

  useEffect(() => {
    const timer = window.setTimeout(dismiss, durationMs);
    return () => window.clearTimeout(timer);
    // dismiss 只读 ref 与 onDismiss，onDismiss 由页面稳定传参。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durationMs]);

  return (
    <div className="pointer-events-none fixed right-4 top-[69px] z-40 flex justify-end print:hidden">
      <div
        role="status"
        aria-live="polite"
        className="quote-v3-rise pointer-events-auto flex max-w-[26rem] items-start gap-2.5 rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 shadow-[0_10px_28px_-16px_rgba(24,24,27,0.35)]"
      >
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden />
        <p className="min-w-0 text-xs leading-5 text-zinc-600">
          <span className="font-medium text-zinc-800">已恢复此标签页中尚未保存的报价。</span>
          {priceBookChanged ? "价目表已有更新，当前金额已按最新版本重算，请核对后保存。" : "需求材料和人工修改均已保留。"}
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="关闭恢复提示"
          className="shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}
