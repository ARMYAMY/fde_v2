import type { ReactNode, RefObject } from "react";
import { ArrowUpRight, Sparkles } from "lucide-react";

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
  headingRef?: RefObject<HTMLDivElement | null>;
  onOpenQuestions: () => void;
};

type Props = {
  baseline?: Baseline;
  estimate?: Estimate | null;
  /** 待确认清单（默认收起的一行），与结论同卡。 */
  questionsPanel?: ReactNode;
};

/**
 * LANE-A · 「客户需求已确认 + 交付估算」合并卡的内容行（v4 红白灰）。
 * 由 QuoteRequirementInput 的白卡统一提供边框（footer 槽位），这里只渲染两张内容行：
 *   1) 计价基线一行（原先独立的灰色参数长条）
 *   2) 「已生成报价草稿」结论一行（原先独立的绿色估算卡）
 * 因此页面上不再有 4 层细长横条，也没有框套框。用色克制：强调只用正红，其余中性灰。
 */
export function QuoteContextFooter({ baseline, estimate, questionsPanel }: Props) {
  return (
    <>
      {baseline && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-zinc-100 px-3.5 py-2 text-[11px] leading-5 text-zinc-500">
          <span className="inline-flex items-center gap-1 font-medium text-zinc-700">计价基线 {baseline.bookName} v{baseline.version}</span>
          <span aria-hidden className="h-3 w-px bg-zinc-200" />
          <span className="tabular-nums">{baseline.roleCount} 角色 · {baseline.catalogCount} 条标准价目</span>
          <span aria-hidden className="h-3 w-px bg-zinc-200" />
          <span className="tabular-nums">{baseline.taxSummary}</span>
          <span aria-hidden className="h-3 w-px bg-zinc-200" />
          <span className="tabular-nums">{baseline.floorSummary}</span>
          {baseline.onOpenPriceBook && (
            <button
              type="button"
              onClick={baseline.onOpenPriceBook}
              className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-md px-1 py-0.5 font-medium text-zinc-600 transition-colors hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
            >
              查看价目表<ArrowUpRight className="size-3" aria-hidden />
            </button>
          )}
        </div>
      )}

      {estimate && (
        <div ref={estimate.headingRef} tabIndex={-1} className="scroll-mt-24 border-t border-zinc-100 px-3.5 py-2.5 outline-none">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
              <Sparkles className="size-2.5" aria-hidden />
              已生成报价草稿
            </span>
            <h3 className="min-w-0 truncate text-sm font-semibold tracking-tight text-zinc-900">{estimate.title}</h3>
            <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600">可直接修改</span>
            {estimate.questionCount > 0 && (
              <button
                type="button"
                onClick={estimate.onOpenQuestions}
                className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600 underline-offset-2 transition-colors hover:bg-zinc-200 hover:text-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600"
              >
                {estimate.questionCount} 项待确认
              </button>
            )}
          </div>
          <p className="mt-1 line-clamp-2 max-w-[92ch] text-xs leading-5 text-zinc-500">{estimate.summary}</p>
        </div>
      )}

      {questionsPanel}
    </>
  );
}
