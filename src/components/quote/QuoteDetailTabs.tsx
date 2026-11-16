import { useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { QUOTE_TAB_LABELS, type QuoteTabKey, type useTabPanel } from "@/components/quote/useTabPanel";

type TabState = ReturnType<typeof useTabPanel>;

type Props = {
  tab: TabState;
  /** 待确认 Tab 仅在有内容时出现；空数组时整个 Tab 隐藏。 */
  questions: string[];
  assumptions: string[];
  evidence: Array<{ itemId: string; quote: string }>;
  children: (active: QuoteTabKey) => ReactNode;
};

const ID = "quote-detail-tabs";

/** 报价明细之后的区块 Tab 条：同一时刻只渲染一个面板；空数据 Tab 隐藏；打印输出当前面板。 */
export function QuoteDetailTabs({ tab, questions, assumptions, evidence, children }: Props) {
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const hasConfirm = questions.length > 0 || assumptions.length > 0 || evidence.length > 0;
  const keys = useMemoKeys(hasConfirm);
  if (!keys.includes(tab.tab) && tab.tab !== "pricing") {
    // 当前 Tab 被隐藏（无数据）时落到默认 Tab，不渲染空面板。
    keys.push(tab.tab);
  }
  const active = keys.includes(tab.tab) ? tab.tab : keys[0];
  return (
    <section className="quote-tabs overflow-hidden rounded-2xl border border-zinc-200 bg-white print:break-inside-avoid">
      <div role="tablist" aria-label="报价明细下的补充信息" className="flex gap-1 overflow-x-auto border-b border-zinc-100 px-2 pt-2 scrollbar-none">
        {keys.map((key, index) => (
          <button
            key={key}
            ref={el => { buttonsRef.current[index] = el; }}
            type="button"
            role="tab"
            id={`${ID}-tab-${key}`}
            aria-selected={active === key}
            aria-controls={`${ID}-panel-${key}`}
            tabIndex={active === key ? 0 : -1}
            onClick={() => tab.select(key)}
            onKeyDown={event => tab.onKeyDown(event, index, buttonsRef.current)}
            className={cn(
              "shrink-0 whitespace-nowrap rounded-t-lg px-4 py-2.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-red-600",
              active === key
                ? "border-b-2 border-red-600 font-medium text-zinc-900"
                : "border-b-2 border-transparent text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800",
            )}
          >
            {QUOTE_TAB_LABELS[key]}
            {key === "confirm" && questions.length > 0 && (
              <span className="ml-1.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">{questions.length}</span>
            )}
          </button>
        ))}
      </div>
      <div
        key={active}
        role="tabpanel"
        id={`${ID}-panel-${active}`}
        aria-labelledby={`${ID}-tab-${active}`}
        tabIndex={0}
        className="quote-tabs-panel p-5 pt-4 text-sm focus-visible:outline-none"
      >
        {children(active)}
      </div>
    </section>
  );
}

function useMemoKeys(hasConfirm: boolean): QuoteTabKey[] {
  const keys: QuoteTabKey[] = ["schedule"];
  if (hasConfirm) keys.push("confirm");
  keys.push("advice", "pricing");
  return keys;
}
