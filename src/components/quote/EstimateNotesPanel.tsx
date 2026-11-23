/**
 * 估算说明（2026-11-20 第三版收敛）：
 * - 估算后的「待确认」不再是一套独立工作流，而是报价下方的一张紧凑说明卡。
 * - 一行结论 + 可展开的假设 + 待客户确认清单（只保留复制，导出/发送留给保存后的报价详情）。
 * - 同类项目未校准时不展示内部口径说明，避免正文被噪音占满。
 */
import { useState } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BuilderCalibration, BuilderMemoryReference } from "@contracts/quoteBuilderEstimate";

type Props = {
  questions: string[];
  assumptions: string[];
  calibration?: BuilderCalibration;
  memoryReferences?: BuilderMemoryReference[];
  evidence: Array<{ itemId: string; quote: string }>;
  items: Array<{ id: string; name: string }>;
};

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 非安全上下文下走 textarea 兼容路径。
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function EstimateNotesPanel({ questions, assumptions, calibration, memoryReferences = [], evidence, items }: Props) {
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const appliedCalibration = calibration?.status === "applied" ? calibration : null;

  async function copyQuestions() {
    const ok = await copyText(questions.map((question, index) => `${index + 1}. ${question}`).join("\n"));
    setCopied(ok ? "ok" : "fail");
    window.setTimeout(() => setCopied("idle"), 2000);
  }

  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-zinc-500">
        初版已生成，金额按 {assumptions.length} 条假设计算
        {questions.length > 0 ? `；${questions.length} 项建议补充，不影响当前金额` : "；暂无待补充事项"}。
        {appliedCalibration && ` 已参考 ${appliedCalibration.independentQuotes} 个同类项目：${appliedCalibration.uncalibratedDays} → ${appliedCalibration.adjustedDays} 人天。`}
      </p>

      {assumptions.length > 0 && (
        <details className="group overflow-hidden rounded-xl border border-zinc-200/80 bg-white">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-medium text-zinc-700 outline-none focus-visible:ring-2 focus-visible:ring-red-200">
            本次估算的假设
            <span className="ml-auto text-[11px] font-normal tabular-nums text-zinc-400">{assumptions.length} 条</span>
            <ChevronDown className="size-3.5 shrink-0 text-zinc-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
          </summary>
          <ol className="divide-y divide-zinc-100 border-t border-zinc-100">
            {assumptions.map((assumption, index) => (
              <li key={index} className="flex items-start gap-2.5 px-4 py-2.5">
                <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[10px] font-semibold tabular-nums text-zinc-600">{index + 1}</span>
                <span className="min-w-0 flex-1 text-[12px] leading-5 text-zinc-600">{assumption}</span>
              </li>
            ))}
          </ol>
          {memoryReferences.length > 0 && (
            <details className="border-t border-zinc-100 px-4 py-2.5 text-[11px] text-zinc-500">
              <summary className="w-fit cursor-pointer text-red-700">已参考 {memoryReferences.length} 条团队经验</summary>
              <ul className="mt-2 space-y-2">
                {memoryReferences.map(memory => (
                  <li key={memory.id} className="rounded-lg bg-zinc-50 px-3 py-2">
                    <a className="font-medium text-red-700 hover:underline" href={`#/quotes/${memory.quoteId}`}>{memory.quoteNo} · {memory.customerName}</a>
                    <p className="mt-0.5 whitespace-pre-wrap break-words">{memory.content}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </details>
      )}

      {questions.length > 0 && (
        <section aria-label="建议补充事项" className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-100 px-4 py-2.5">
            <p className="text-xs font-medium text-zinc-700">建议补充<span className="ml-1.5 text-[11px] font-normal text-zinc-400">不影响金额</span></p>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900" onClick={() => void copyQuestions()}>
              {copied === "ok" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied === "ok" ? "已复制" : copied === "fail" ? "复制失败" : "复制清单"}
            </Button>
          </div>
          <ol className="divide-y divide-zinc-100">
            {questions.map((question, index) => (
              <li key={index} className="flex items-start gap-2.5 px-4 py-2.5">
                <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[10px] font-semibold tabular-nums text-zinc-600">{index + 1}</span>
                <span className="min-w-0 flex-1 text-[12px] leading-5 text-zinc-600">{question}</span>
              </li>
            ))}
          </ol>
          <p className="border-t border-zinc-100 px-4 py-2 text-[11px] leading-4 text-zinc-500">保存后可在报价详情里导出或发送给客户。</p>
        </section>
      )}

      {evidence.length > 0 && (
        <details className="group overflow-hidden rounded-xl border border-zinc-200/80 bg-white">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-medium text-zinc-700 outline-none focus-visible:ring-2 focus-visible:ring-red-200">
            客户原文依据
            <span className="ml-auto text-[11px] font-normal tabular-nums text-zinc-400">{evidence.length} 条</span>
            <ChevronDown className="size-3.5 shrink-0 text-zinc-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
          </summary>
          <ul className="space-y-2 border-t border-zinc-100 px-4 py-3">
            {evidence.map((entry, index) => (
              <li key={index} className="rounded-lg bg-zinc-50 px-3 py-2 text-[12px] leading-5 text-zinc-600">
                <span className="text-zinc-500">{items.find(item => item.id === entry.itemId)?.name}：</span>{entry.quote}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
