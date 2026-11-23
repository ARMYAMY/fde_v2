/**
 * AI 追问补充面板（2026-11-20，收敛版）：
 * - 估算因缺少关键信息被拦下时，追问逐条给出答复位置，而不是一条错误文案。
 * - 只有一个出口「按现有信息先估算」：未填项由 AI 按假设披露，不再重复追问。
 * - 答复作为结构化澄清记录提交，不写回需求原文，避免问答段落越堆越长。
 */
import { useState, type KeyboardEvent } from "react";
import { MessageSquareText, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props = {
  questions: string[];
  disabled?: boolean;
  /** 提交客户答复；未填项由 AI 按假设处理。 */
  onSubmit: (answers: Array<{ question: string; reply: string }>, extra: string) => void;
};

const ANSWER_MAX = 500;
const EXTRA_MAX = 500;

export function EstimateClarificationPanel({ questions, disabled = false, onSubmit }: Props) {
  const [replies, setReplies] = useState<Record<number, string>>({});
  const [extra, setExtra] = useState("");
  const answered = Object.values(replies).filter(reply => reply.trim()).length;

  const submit = () => {
    if (disabled) return;
    onSubmit(questions.map((question, index) => ({ question, reply: replies[index] ?? "" })), extra.trim());
  };
  const submitOnShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  };

  return (
    <section aria-label="AI 追问补充" className="overflow-hidden rounded-xl border border-red-200/70 bg-red-50/40">
      <div className="flex flex-wrap items-start gap-3 border-b border-red-100/80 px-4 py-3.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-red-100 text-red-600"><MessageSquareText className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-sm font-semibold text-zinc-900">AI 需要补充 {questions.length} 项信息</p>
            <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-red-700 ring-1 ring-red-200">尚未生成报价</span>
          </div>
          <p className="mt-1 text-xs leading-5 text-zinc-600">能确认的逐条填写；留空或写「待客户确认」的，AI 会按合理假设先出初版，不再重复追问。</p>
        </div>
        <Button size="sm" className="h-8 w-full shrink-0 px-3 text-xs sm:w-auto" disabled={disabled} onClick={submit}>
          <RefreshCw className="size-3.5" />按现有信息先估算
        </Button>
      </div>

      <div className="space-y-2.5 px-4 py-4">
        {questions.map((question, index) => (
          <div key={index} className="rounded-lg border border-zinc-200/80 bg-white p-3">
            <div className="flex items-start gap-2.5">
              <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-red-50 text-[10px] font-semibold tabular-nums text-red-700 ring-1 ring-red-100">{index + 1}</span>
              <p className="min-w-0 flex-1 text-[13px] leading-5 text-zinc-800">{question}</p>
            </div>
            <textarea
              aria-label={`第 ${index + 1} 项补充`}
              value={replies[index] ?? ""}
              disabled={disabled}
              rows={2}
              maxLength={ANSWER_MAX}
              onKeyDown={submitOnShortcut}
              onChange={event => setReplies(current => ({ ...current, [index]: event.target.value }))}
              placeholder="在这里补充这一项；不清楚可写「待客户确认」"
              className="mt-2 block w-full resize-y rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12px] leading-5 text-zinc-800 outline-none placeholder:text-zinc-400 focus:border-red-400 focus:ring-2 focus:ring-red-100 disabled:bg-zinc-50 disabled:text-zinc-500"
            />
          </div>
        ))}

        <div className="rounded-lg border border-dashed border-zinc-300 bg-white/70 p-3">
          <label htmlFor="quote-clarification-extra" className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-700">
            其他补充
            <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">可选</span>
          </label>
          <textarea
            id="quote-clarification-extra"
            aria-label="其他补充"
            value={extra}
            disabled={disabled}
            rows={2}
            maxLength={EXTRA_MAX}
            onKeyDown={submitOnShortcut}
            onChange={event => setExtra(event.target.value)}
            placeholder="还有哪些会影响人天和交付的风险或约束？例如：3 周内上线、已有 GPU 服务器、需等保合规、客户现场培训。"
            className="mt-2 block w-full resize-y rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12px] leading-5 text-zinc-800 outline-none placeholder:text-zinc-400 focus:border-red-400 focus:ring-2 focus:ring-red-100 disabled:bg-zinc-50 disabled:text-zinc-500"
          />
        </div>
      </div>

      <div className="border-t border-red-100/80 bg-white px-4 py-2.5 text-[11px] leading-4 text-zinc-500">
        未填项按假设处理，不改需求原文；填好后按 Ctrl/⌘ + Enter 可直接提交。{answered > 0 && <span className="ml-1 tabular-nums text-zinc-600">已填 {answered} 项</span>}
      </div>
    </section>
  );
}
