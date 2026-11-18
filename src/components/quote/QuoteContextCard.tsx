import type { RefObject } from "react";
import { ArrowUpRight } from "lucide-react";

type Baseline = {
  bookName: string;
  version: number;
  roleCount: number;
  catalogCount: number;
  taxSummary: string;
  floorSummary: string;
  onOpenPriceBook?: () => void;
};

type Estimate = {
  title: string;
  summary: string;
  questionCount: number;
  onOpenQuestions: () => void;
};

type Props = {
  baseline?: Baseline;
  estimate?: Estimate | null;
  headingRef?: RefObject<HTMLDivElement | null>;
};

/**
 * LANE-A · 「客户需求已确认 + 交付估算」合并卡的内容行（v4 红白灰）。
 * 由 QuoteRequirementInput 的白卡统一提供边框（footer 槽位），这里只渲染：
 *   1) 「已生成报价草稿」结论一行（标题、待确认入口、一句摘要）
 *   2) 计价口径：默认一行，点开才展开税率与红线全量说明
 * 待确认清单的复制/导出动作放在明细下方「待确认」Tab，不再在需求卡里重复占一行。
 */
export function QuoteContextFooter({ baseline, estimate, headingRef }: Props) {
  return (
    <>
      {estimate && (
        <div data-testid="quote-estimate-summary" ref={headingRef} tabIndex={-1} className="scroll-mt-24 border-t border-zinc-100 px-3.5 py-2 outline-none">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 truncate text-sm font-semibold tracking-tight text-zinc-900">{estimate.title}</h3>
            {estimate.questionCount > 0 && (
              <button
                type="button"
                onClick={estimate.onOpenQuestions}
                className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600 underline-offset-2 transition-colors hover:bg-zinc-200 hover:text-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600"
                title="打开待确认清单：复制、导出或发飞书给客户"
              >
                {estimate.questionCount} 项待确认
              </button>
            )}
          </div>
          <p className="mt-0.5 line-clamp-2 max-w-[92ch] text-xs leading-5 text-zinc-500 sm:line-clamp-1">{estimate.summary}</p>
        </div>
      )}

      {baseline && (
        <details className="group border-t border-zinc-100 px-3.5 py-1.5 text-[10px] leading-4 text-zinc-500">
          <summary className="w-fit cursor-pointer select-none rounded-sm outline-none hover:text-zinc-700 focus-visible:ring-2 focus-visible:ring-red-200">
            计价依据 · {baseline.bookName} v{baseline.version}
          </summary>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pb-0.5">
            <span className="tabular-nums">{baseline.roleCount} 个角色 · {baseline.catalogCount} 条价目 · {baseline.taxSummary}</span>
            <span aria-hidden className="h-3 w-px bg-zinc-200" />
            <span className="tabular-nums">{baseline.floorSummary}</span>
            {baseline.onOpenPriceBook && (
              <button
                type="button"
                onClick={baseline.onOpenPriceBook}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1 py-0.5 font-medium text-zinc-600 transition-colors hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                查看价目表<ArrowUpRight className="size-3" aria-hidden />
              </button>
            )}
          </div>
        </details>
      )}
    </>
  );
}
