import type { ReactNode } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { cn } from "@/lib/utils";

type HeaderProps = {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
};

/** 报价模块统一页头：品牌红线、标题层级与操作区保持同一节奏。 */
export function QuotePageHeader({ eyebrow = "FDE · QUOTATION", title, description, actions, onBack, backLabel = "返回报价" }: HeaderProps) {
  return (
    <header className="space-y-5">
      {onBack && (
        <button type="button" onClick={onBack} className="-ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200">
          <ArrowLeft className="size-3.5" />{backLabel}
        </button>
      )}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <span aria-hidden className="mb-3 block h-[2px] w-8 rounded-full bg-red-600" />
          <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">{eyebrow}</p>
          <h1 className="mt-2 text-[26px] font-semibold leading-[1.15] tracking-[-0.025em] text-zinc-900 sm:text-[30px]">{title}</h1>
          <p className="mt-2.5 max-w-[62ch] text-sm leading-6 text-zinc-500">{description}</p>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

const STEPS = ["提供需求", "核对报价", "保存"] as const;
type StepNumber = 1 | 2 | 3;

/** 轻量步骤条：完成步（绿勾）/当前步（品牌红+呼吸）/未来步（浅描边）一眼可分，不抢主内容注意力。 */
export function QuoteStepTrail({ current }: { current: StepNumber }) {
  return (
    <ol aria-label="报价步骤" className="flex flex-wrap items-center gap-2 rounded-full border border-zinc-200/80 bg-white px-3.5 py-2 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
      {STEPS.map((label, index) => {
        const number = (index + 1) as StepNumber;
        const state = number < current ? "done" : number === current ? "active" : "todo";
        return (
          <li key={label} className="flex items-center gap-2" aria-current={state === "active" ? "step" : undefined}>
            {index > 0 && <span aria-hidden className={cn("h-px w-3", state === "done" || number === current ? "bg-zinc-300" : "bg-zinc-200")} />}
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums transition-colors",
                state === "active" && "quote-v3-step-active bg-red-600 text-white ring-4 ring-red-50",
                state === "done" && "bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/70",
                state === "todo" && "border border-dashed border-zinc-300 bg-white text-zinc-400"
              )}
            >
              {state === "done" ? <Check className="size-3" /> : number}
            </span>
            <span className={cn("text-xs transition-colors", state === "active" ? "font-medium text-zinc-900" : state === "done" ? "text-zinc-600" : "text-zinc-400")}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
