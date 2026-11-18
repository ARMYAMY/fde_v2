import { useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, BookOpen, Loader2, Sparkles } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { useRetryingAiMutation } from "@/hooks/useRetryingAiMutation";
import { AiBusyRetryHint } from "@/components/quote/AiBusyRetryHint";

type Citation = {
  docKey: string;
  sourceType: string;
  quoteId: number | null;
  contractId: number | null;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  status: string;
  amountBandLabel: string;
  occurredAtMs: number;
};

type DraftData = {
  source: "kb" | "empty";
  proposal: {
    title: string;
    summary: string;
    items: Array<{ kind: string; name: string; note: string; roleId: string; days: number; headcount: number; months: number; suggestedDays: number | null }>;
    assumptions: string[];
    questions: string[];
    historicalPatterns: string[];
  };
  citations: Citation[];
  degraded?: string;
};

type DraftMutation = {
  mutateAsync?: (input: { requirement: string; customerName?: string }) => Promise<{ enabled: boolean; data: DraftData | null }>;
  isPending?: boolean;
  error?: unknown;
  data?: { enabled: boolean; data: DraftData | null } | null;
};

/** 测试桩可能没有 openjiuwenKb 命名空间：缺省 mutation 视为未启用。 */
const NO_DRAFT: DraftMutation = { isPending: false, error: null, data: null };

const KIND_LABELS: Record<string, string> = {
  custom: "定制",
  training: "培训",
  outsourcing: "驻场",
  hardware: "硬件代采",
};

function dayText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * 「新建报价」页的 AI 起草入口（层③）：
 * 需求写好后，基于知识库历史报价生成草稿建议（结构化 items + 溯源引用）。
 * 输出只是建议——每一条都需人工确认后走现有「估算工作量与报价」/手动添加流程，
 * 本面板不写明细、不保存报价。
 */
export function OpenjiuwenKbDraftSection({ requirement, customerName, disabled }: { requirement: string; customerName?: string | null; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  // 防御式访问：测试桩可能没有 openjiuwenKb 命名空间，缺省视为未启用。
  const kb = (trpc as {
    openjiuwenKb?: {
      draft: { useMutation: () => DraftMutation };
      status: { useQuery: (input: undefined, opts?: unknown) => { data: { enabled: boolean } | undefined } };
    };
  }).openjiuwenKb;
  // busy 时自动重试（限次指数退避），重试期间由 AiBusyRetryHint 提示，不闪中间错误。
  const draft = useRetryingAiMutation(kb?.draft.useMutation() ?? NO_DRAFT);
  const status = kb?.status.useQuery(undefined, { retry: false, staleTime: 5 * 60_000 }) ?? { data: undefined };
  const ready = requirement.trim().length >= 10;

  if (status.data && !status.data.enabled) return null;
  if (!kb) return null;

  function run() {
    if (draft.isPending || !ready || !draft.mutate) return;
    setOpen(true);
    draft.mutate({ requirement: requirement.trim().slice(0, 4000), customerName: customerName?.trim() || undefined });
  }

  const data = draft.data?.enabled ? draft.data.data : null;

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <BookOpen className="h-4 w-4 text-zinc-500" aria-hidden />
          知识库起草参考
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-normal text-zinc-500">建议需人工确认</span>
          <Button size="sm" variant="outline" className="ml-auto h-7 px-2.5 text-[11px]" onClick={run} disabled={disabled || draft.isPending || !ready} title={ready ? "基于历史报价生成草稿建议" : "先写下至少 10 个字的需求"}>
            {draft.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Sparkles className="size-3.5" aria-hidden />}
            参考历史起草
          </Button>
        </CardTitle>
      </CardHeader>
      {(open || draft.data || draft.error) && (
        <CardContent className="space-y-3">
          {draft.isPending && (
            <p className="flex items-center gap-1.5 text-xs text-zinc-500">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              正在检索知识库历史报价并生成建议…
            </p>
          )}
          {draft.retry && <AiBusyRetryHint label="起草" info={draft.retry} />}
          {draft.error && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11.5px] leading-5 text-red-700">
              起草暂时不可用：{draft.error.message.slice(0, 120)}。不影响正常估算流程。
            </p>
          )}
          {data && data.source === "empty" && (
            <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-3 text-[12px] leading-5 text-zinc-500">{data.proposal.summary}</p>
          )}
          {data && data.source === "kb" && (
            <>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
                <p className="text-[12px] font-medium text-zinc-800">{data.proposal.title}</p>
                <p className="mt-1 text-[11.5px] leading-5 text-zinc-600">{data.proposal.summary}</p>
              </div>
              {data.proposal.items.length > 0 && (
                <div>
                  <p className="mb-1 text-[10px] tracking-[0.08em] text-zinc-500">建议条目（{data.proposal.items.length}，供人工确认，未写入明细）</p>
                  <ul className="space-y-1">
                    {data.proposal.items.map((item, index) => (
                      <li key={index} className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-[11.5px] leading-5">
                        <span className={cn("mt-1 shrink-0 rounded px-1.5 py-0.5 text-[10px]", item.kind === "hardware" ? "bg-blue-50 text-blue-700" : item.kind === "training" ? "bg-amber-50 text-amber-700" : item.kind === "outsourcing" ? "bg-violet-50 text-violet-700" : "bg-zinc-100 text-zinc-600")}>
                          {KIND_LABELS[item.kind] ?? item.kind}
                        </span>
                        <div className="min-w-0">
                          <p className="font-medium text-zinc-800">
                            {item.name}
                            {item.suggestedDays != null && <span className="ml-1.5 font-normal tabular-nums text-zinc-500">建议 {item.suggestedDays} 人天</span>}
                            {item.kind === "outsourcing" && <span className="ml-1.5 font-normal tabular-nums text-zinc-500">建议 {item.headcount} 人 × {item.months} 月</span>}
                          </p>
                          <p className="text-zinc-500">{item.note}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {data.proposal.historicalPatterns.length > 0 && (
                <div>
                  <p className="mb-1 text-[10px] tracking-[0.08em] text-zinc-500">历史模式（来自知识库，脱敏口径）</p>
                  <ul className="space-y-0.5">
                    {data.proposal.historicalPatterns.map((pattern, index) => (
                      <li key={index} className="flex gap-1.5 text-[11.5px] leading-5 text-zinc-600"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>{pattern}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              {data.proposal.questions.length > 0 && (
                <div>
                  <p className="mb-1 text-[10px] tracking-[0.08em] text-zinc-500">待确认</p>
                  <ul className="space-y-0.5">
                    {data.proposal.questions.map((question, index) => (
                      <li key={index} className="flex gap-1.5 text-[11.5px] leading-5 text-amber-800"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-amber-400" /><span>{question}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              {data.citations.length > 0 && (
                <details className="rounded-lg border border-zinc-100 px-2 py-1.5" open>
                  <summary className="cursor-pointer text-[11px] text-zinc-500">参考了哪几单（{data.citations.length}）</summary>
                  <div className="mt-1 space-y-0.5">
                    {data.citations.map((citation, index) => (
                      <CitationRow key={citation.docKey} citation={citation} index={index} />
                    ))}
                  </div>
                </details>
              )}
              {data.degraded && data.degraded !== "empty" && (
                <p className="text-[10.5px] text-zinc-400">
                  {data.degraded === "embedding" ? "向量检索暂不可用，已回落关键词检索。" : data.degraded === "rerank" ? "重排暂不可用，按相似度顺序展示。" : "知识库暂无记录。"}
                </p>
              )}
              <p className="text-[10.5px] leading-4 text-zinc-400">以上是 AI 基于历史报价的建议草稿，不是正式明细；确认后请回到「估算工作量与报价」生成可编辑明细，或手动添加。</p>
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function CitationRow({ citation, index }: { citation: Citation; index: number }) {
  const to = citation.sourceType === "quote_contract" && citation.contractId
    ? `/contracts/${citation.contractId}`
    : citation.quoteId
      ? `/quotes/${citation.quoteId}`
      : null;
  const body = (
    <>
      <span className="shrink-0 font-mono text-[10px] text-zinc-400">[{index + 1}]</span>
      <span className="truncate text-[12px] font-medium text-zinc-800">{citation.title || "（无标题）"}</span>
      <span className="shrink-0 text-[10.5px] text-zinc-500">{citation.status} · {citation.amountBandLabel} · {dayText(citation.occurredAtMs)}</span>
    </>
  );
  return to ? (
    <Link to={to} className="group flex items-center gap-1.5 rounded px-1 py-1 transition-colors hover:bg-zinc-50">
      {body}
      <ArrowUpRight className="size-3 shrink-0 text-zinc-300 group-hover:text-zinc-500" aria-hidden />
    </Link>
  ) : (
    <div className="flex items-center gap-1.5 px-1 py-1">{body}</div>
  );
}
