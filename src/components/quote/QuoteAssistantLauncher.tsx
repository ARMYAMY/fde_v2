import { ChevronUp } from "lucide-react";
import { FdeAssistantMark } from "@/components/quote/FdeAssistantArtwork";
import { cn } from "@/lib/utils";

type Props = {
  onClick: () => void;
  disabled?: boolean;
  className?: string;
};

/** 三处工作区共用的辅助入口，浮层内由调用方提供正常文档流位置。 */
export function QuoteAssistantLauncher({ onClick, disabled, className }: Props) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label="打开报价参谋"
      aria-haspopup="dialog"
      className={cn(
        "group inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-zinc-200 bg-white pl-2 pr-3 text-xs font-medium text-zinc-700 shadow-sm transition-colors hover:border-zinc-300 hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none print:hidden",
        className,
      )}
    >
      <span className="flex size-6 items-center justify-center rounded-lg bg-red-50 text-red-600" aria-hidden>
        <FdeAssistantMark className="size-5" />
      </span>
      报价参谋
      <ChevronUp className="ml-1 size-3 text-zinc-400" aria-hidden />
    </button>
  );
}
