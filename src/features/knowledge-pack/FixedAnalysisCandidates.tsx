import type { ComponentProps, ReactNode } from "react";
import { CandidateSource } from "@/components/customer/CandidateSource";
import type { CandidateReviewRow } from "./candidateRows";

const labels = { need: "新增需求", attitude: "态度变化", risk: "风险信号", commitment: "拜访承诺" };
const unavailable = { missing: "原候选已从当前核对内容移除。", ambiguous: "当前编辑内容的来源存在歧义，请核对原生成内容。", untracked_edit: "当前编辑内容尚未与原候选建立可靠关联。" };

export function FixedAnalysisCandidates({ rows, readSource, renderCandidateDetails }: {
  rows: readonly CandidateReviewRow[];
  readSource: ComponentProps<typeof CandidateSource>["readSource"];
  renderCandidateDetails?: (row: CandidateReviewRow) => ReactNode;
}) {
  return <section aria-label="固定分析候选" className="min-w-0 space-y-3 rounded-xl border border-zinc-200 bg-white p-4 sm:p-5">
    <h3 className="text-base font-semibold text-zinc-900">原生成候选与来源</h3>
    {!rows.length && <p className="text-sm text-zinc-500">本次分析未生成候选。</p>}
    <ul role="list" className="space-y-3">
      {rows.map(row => <li key={JSON.stringify([row.summaryId, row.candidate.id])} data-candidate-id={row.candidate.id}
        className="min-w-0 space-y-2 rounded-lg border border-zinc-200 p-3 text-sm [overflow-wrap:anywhere]">
        <p className="text-xs font-medium text-zinc-500">{labels[row.candidate.category]} · 分析版本 {row.analysisVersion}</p>
        {row.candidate.category === "attitude" && <p className="text-zinc-600">{row.candidate.person}</p>}
        {row.candidate.category === "commitment" && <p className="text-xs text-zinc-600">{row.candidate.owner === "customer" ? "客户承诺" : "我方承诺"} · {row.candidate.dueDate || "未记录截止日期"}</p>}
        <p className="whitespace-pre-wrap text-zinc-800">{row.candidate.content}</p>
        <CandidateSource citation={row.candidate.evidence} readSource={readSource} />
        {row.current.status === "unavailable" && <p className="text-xs text-amber-700">{unavailable[row.current.reason]}</p>}
        {renderCandidateDetails?.(row)}
      </li>)}
    </ul>
  </section>;
}
