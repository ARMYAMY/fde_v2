import { useState } from "react";
import { Link, useLocation } from "react-router";
import { FileText } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { QuoteDialogContent, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { materialReviewPath } from "@/components/knowledge-pack/materialContext";
import type { CommitmentArchiveSource, CommitmentSourceInput } from "@contracts/customerCommitmentArchive";

const queryOptions = { retry: false, staleTime: 0, gcTime: 0, trpc: { abortOnUnmount: true } } as const;
const unavailableMessages = {
  forbidden: "当前无权查看此来源原资料",
  source_missing: "来源拜访已不可用",
  fixed_result_missing: "来源分析或材料版本不可用",
  citation_unavailable: "此历史来源缺少可核验的原文定位",
};

function SourceContent({ input }: { input: CommitmentSourceInput }) {
  const query = trpc.actionItem.commitmentSource.useQuery(input, queryOptions);
  const location = useLocation();
  if (query.isFetching) return <p role="status">正在核验来源权限并读取原版本…</p>;
  if (query.error) return <p role="alert">{query.error.message}</p>;
  const result = query.data;
  if (!result) return null;
  if (result.status === "unavailable") return <p role="status">{unavailableMessages[result.reason]}</p>;
  const { citation, material, ref } = result;
  const matches = material.version === citation.materialVersion && citation.start >= 0
    && citation.end > citation.start && material.content.slice(citation.start, citation.end) === citation.quote;
  if (!matches) return <p role="status">此来源的原文定位已失效。</p>;
  const analysisPath = `${materialReviewPath(ref, location.pathname + location.search)}&taskId=${ref.taskId}&resultId=${ref.summaryId}`;
  return <div className="min-w-0 space-y-3 text-sm">
    <p className="break-words text-zinc-500">{material.fileName || "拜访材料"} · 材料版本 {material.version} · 分析版本 {result.analysisVersion}</p>
    <div role="region" aria-label="承诺来源原文" tabIndex={0}
      className="max-h-[50dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-3">
      {material.content.slice(0, citation.start)}<mark className="rounded bg-amber-200">{citation.quote}</mark>{material.content.slice(citation.end)}
    </div>
    <details><summary className="cursor-pointer text-zinc-600">查看当时分析原结果</summary>
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(result.generatedSummary, null, 2)}</pre>
    </details>
    <Link className="inline-block text-red-600 underline" to={analysisPath}>打开固定分析核对页</Link>
  </div>;
}

function AvailableSource({ groupId, itemId, source }: {
  groupId: number; itemId: number; source: Extract<CommitmentArchiveSource, { status: "available" }>;
}) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs">
      <FileText className="size-3.5" aria-hidden="true" />查看材料版本 {source.ref.version} 来源
    </Button></DialogTrigger>
    <QuoteDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
      <QuoteDialogHeader icon={FileText} title="承诺采用来源" description="读取当时的材料与分析版本。" />
      {open && <SourceContent input={{ groupId, itemId, candidateId: source.candidateId }} />}
    </QuoteDialogContent>
  </Dialog>;
}

export default function CustomerCommitmentArchive({ groupId }: { groupId: number }) {
  const { user } = useAuth();
  return <CommitmentArchive key={`${user?.id}:${groupId}`} groupId={groupId} />;
}

function CommitmentArchive({ groupId }: { groupId: number }) {
  const query = trpc.actionItem.confirmedArchive.useQuery({ groupId }, queryOptions);
  if (query.isFetching) return <p role="status" className="text-sm text-zinc-500">正在读取已确认承诺…</p>;
  if (query.error) return <div className="space-y-2 text-sm"><p role="alert">{query.error.message}</p>
    <Button type="button" variant="link" size="sm" onClick={() => void query.refetch()}>重新读取</Button></div>;
  const archive = query.data;
  if (!archive) return null;
  return <div role="region" aria-label="客户累计承诺" className="min-w-0 space-y-3">
    {archive.items.length === 0 && <p className="text-sm text-zinc-500">暂无已采用承诺。</p>}
    {archive.items.map(item => <article key={item.id} className="min-w-0 space-y-2 rounded-lg border border-zinc-200 p-3">
      <p className="whitespace-pre-wrap break-words text-sm text-zinc-900">{item.content}</p>
      <p className="text-xs text-zinc-500">{item.owner === "customer" ? "客户方" : "我方"} · 到期日 {item.dueDate || "未记录"}</p>
      <details className="text-xs text-zinc-500"><summary className="cursor-pointer">采用与变更记录</summary>
        <p className="mt-2">采用人 {item.adoptedBy == null ? "未记录" : `#${item.adoptedBy}`} · {item.adoptedAt ? new Date(item.adoptedAt).toLocaleString("zh-CN") : "时间未记录"}</p>
        {item.changes.map((change, index) => <div key={`${change.candidateId}:${index}`} className="mt-2 space-y-1 border-t border-zinc-100 pt-2">
          <p>操作人 #{change.createdBy} · {change.decision === "update" ? "覆盖" : change.decision === "attach_evidence" ? "补充证据" : "采用"}</p>
          {change.before && <p className="break-words">原值 {change.before.content} · {change.before.dueDate || "日期未记录"}</p>}
          {change.after && <p className="break-words">确认值 {change.after.content} · {change.after.dueDate || "日期未记录"}</p>}
        </div>)}
      </details>
      <div className="flex flex-wrap gap-x-4 gap-y-2">{item.sources.map(source => source.status === "available"
        ? <AvailableSource key={`${source.candidateId}:available`} groupId={groupId} itemId={item.id} source={source} />
        : <p key={`${source.candidateId}:unavailable`} className="text-xs text-zinc-500">{unavailableMessages[source.reason]}</p>)}</div>
    </article>)}
    {archive.unverifiedCount > 0 && <p className="text-xs text-zinc-500">另有 {archive.unverifiedCount} 条历史行动项尚缺内容采用依据。</p>}
  </div>;
}
