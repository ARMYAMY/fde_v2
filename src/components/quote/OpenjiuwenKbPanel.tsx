import { useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, History, Loader2, Sparkles } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useRetryingAiMutation } from "@/hooks/useRetryingAiMutation";
import { AiBusyRetryHint } from "@/components/quote/AiBusyRetryHint";

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pending_approval: "待审批",
  approved: "已批准待发送",
  sent: "已发送",
  accepted: "已成交",
  rejected: "已丢单",
  expired: "已过期",
  archived: "已归档",
  finalized: "已定稿",
  signed: "已签署",
  void: "已作废",
};

const STATUS_STYLES: Record<string, string> = {
  accepted: "bg-emerald-50 text-emerald-700",
  archived: "bg-emerald-50 text-emerald-700",
  signed: "bg-emerald-50 text-emerald-700",
  rejected: "bg-red-50 text-red-700",
  expired: "bg-zinc-100 text-zinc-600",
  sent: "bg-red-50 text-red-700",
  finalized: "bg-amber-50 text-amber-700",
};

function dayText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function bandRangeText(minCents: number, maxCents: number): string {
  if (!minCents && !maxCents) return "—";
  const wan = (cents: number) => Math.round((cents / 1_000_000) * 10) / 10;
  if (!maxCents || maxCents > 2_000_000_000) return `${wan(minCents)} 万以上`;
  return `${wan(minCents)}–${wan(maxCents)} 万`;
}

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
  snippet: string;
  score: number;
};

type PriceProfile = {
  label: string;
  minBandCents: number;
  maxBandCents: number;
  sampleCount: number;
  acceptedCount: number;
  rejectedCount: number;
};

type HistoryData = {
  history?: Citation[];
  similar?: Citation[];
  priceProfile?: PriceProfile | null;
  degraded?: string;
};

function CitationRow({ citation, showSnippet = false }: { citation: Citation; showSnippet?: boolean }) {
  const to = citation.sourceType === "quote_contract" && citation.contractId
    ? `/contracts/${citation.contractId}`
    : citation.quoteId
      ? `/quotes/${citation.quoteId}`
      : null;
  const body = (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5">
        <span className="truncate text-[12.5px] font-medium text-zinc-800">{citation.title}</span>
        <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[10px]", STATUS_STYLES[citation.status] ?? "bg-zinc-100 text-zinc-600")}>
          {STATUS_LABELS[citation.status] ?? citation.status}
        </span>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
        <span className="tabular-nums">{citation.amountBandLabel}</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">{dayText(citation.occurredAtMs)}</span>
        {citation.quoteNo && <><span aria-hidden>·</span><span className="font-mono">{citation.quoteNo}</span></>}
        {citation.contractNo && <><span aria-hidden>·</span><span className="font-mono">{citation.contractNo}</span></>}
      </div>
      {showSnippet && citation.snippet && (
        <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-zinc-500">{citation.snippet}</p>
      )}
    </div>
  );
  return to ? (
    <Link to={to} className="group flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-zinc-50">
      {body}
      <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-zinc-300 group-hover:text-zinc-500" aria-hidden />
    </Link>
  ) : (
    <div className="flex items-start gap-2 px-2 py-1.5">{body}</div>
  );
}

/**
 * 「历史参考」证据层：该客户历史记录、历史价位带与配置相近的历史报价。
 * 报价详情页把它并进「发送前检查」卡；合同页 2026-11-20 起暂不挂载知识库面板。
 * 知识库为空时只留一行说明，不占一整块虚线空框；知识库开关关闭时整块不渲染。
 */
export function OpenjiuwenHistorySection({
  quoteId,
  showLabel = true,
  className,
}: {
  quoteId: number;
  showLabel?: boolean;
  className?: string;
}) {
  const recall = ((trpc as {
    openjiuwenKb?: { recall?: { useQuery: (input: { quoteId: number }, opts?: unknown) => { data?: { enabled: boolean; data: HistoryData | null } | null; isPending?: boolean; error?: unknown } } };
  }).openjiuwenKb?.recall?.useQuery?.(
    { quoteId },
    { enabled: quoteId > 0, retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false }
  )) ?? { data: undefined, isPending: false, error: null };

  if (recall.data && !recall.data.enabled) return null;

  const data = recall.data?.data ?? null;
  const history = data?.history ?? [];
  const similar = data?.similar ?? [];
  const profile = data?.priceProfile ?? null;
  const loading = recall.isPending && !recall.data;

  return (
    <section className={cn("space-y-2", className)}>
      {showLabel && (
        <div className="flex items-center gap-1.5">
          <History className="size-3.5 text-zinc-400" aria-hidden />
          <p className="text-[12px] font-medium text-zinc-700">历史参考</p>
          <span className="ml-auto text-[10px] text-zinc-400">该客户 · 金额按区间脱敏</span>
        </div>
      )}

      {loading && (
        <p className="flex items-center gap-1.5 text-xs text-zinc-500">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          正在召回该客户的历史报价…
        </p>
      )}

      {!loading && Boolean(recall.error) && (
        <p className="text-[11.5px] text-zinc-500">历史参考暂时不可用，不影响当前报价。</p>
      )}

      {!loading && !recall.error && !history.length && !similar.length && (
        <p className="text-[11.5px] leading-5 text-zinc-500">
          知识库暂无该客户的历史报价；完成一次「已发送/成交」后自动沉淀。
        </p>
      )}

      {profile && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-[11px] text-zinc-500">历史价位带</span>
          <span className="text-[15px] font-semibold leading-tight tabular-nums text-zinc-900">
            {bandRangeText(profile.minBandCents, profile.maxBandCents)}
          </span>
          <span className="text-[11px] text-zinc-500">
            {profile.label} · 样本 {profile.sampleCount} 单
            {profile.acceptedCount > 0 && ` · 成交 ${profile.acceptedCount}`}
            {profile.rejectedCount > 0 && ` · 丢单/过期 ${profile.rejectedCount}`}
          </span>
        </div>
      )}

      {history.length > 0 && (
        <details open={history.length <= 3} className="rounded-lg border border-zinc-100 px-2 py-1.5">
          <summary className="cursor-pointer text-[11px] text-zinc-500">该客户历史报价与合同（{history.length}）</summary>
          <div className="mt-1 space-y-0.5">
            {history.slice(0, 6).map(item => (
              <CitationRow key={item.docKey} citation={item as Citation} />
            ))}
          </div>
        </details>
      )}

      {similar.length > 0 && (
        <details className="rounded-lg border border-zinc-100 px-2 py-1.5">
          <summary className="cursor-pointer text-[11px] text-zinc-500">配置相近的历史报价（{similar.length}）</summary>
          <div className="mt-1 space-y-0.5">
            {similar.slice(0, 4).map(item => (
              <CitationRow key={item.docKey} citation={item as Citation} showSnippet />
            ))}
          </div>
        </details>
      )}

      {data?.degraded && data.degraded !== "empty" && (
        <p className="text-[10.5px] text-zinc-400">
          {data.degraded === "embedding" ? "向量检索暂不可用，已回落关键词检索。" : data.degraded === "rerank" ? "重排暂不可用，按相似度顺序展示。" : "知识库暂无匹配记录。"}
        </p>
      )}
    </section>
  );
}

/**
 * 「历史报价参考」卡片：历史参考 + 「问一问」问答（答案带引用溯源）。
 * 报价详情页不使用本组件：问答统一走「报价参谋」，历史证据并入「发送前检查」卡。
 * 合同页 2026-11-20 起也不再挂载（知识库尚未真正接入，避免常驻空白卡）；保留组件供接入后复用。
 */
export function OpenjiuwenKbPanel({ quoteId, contractId }: { quoteId: number; contractId?: number }) {
  const [question, setQuestion] = useState("");
  const ask = useRetryingAiMutation(trpc.openjiuwenKb.ask.useMutation());
  const recall = ((trpc as {
    openjiuwenKb?: { recall?: { useQuery: (input: { quoteId: number }, opts?: unknown) => { data?: { enabled: boolean; data: HistoryData | null } | null; isPending?: boolean; error?: unknown } } };
  }).openjiuwenKb?.recall?.useQuery?.(
    { quoteId },
    { enabled: quoteId > 0, retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false }
  )) ?? { data: undefined, isPending: false, error: null };

  if (recall.data && !recall.data.enabled) return null;

  const askAnswer = ask.data?.enabled ? ask.data.data : null;

  function submit() {
    const trimmed = question.trim();
    if (trimmed.length < 2 || ask.isPending || !ask.mutate) return;
    ask.mutate({ question: trimmed, quoteId, contractId });
  }

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="h-4 w-4 text-zinc-500" aria-hidden />
          历史报价参考
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-normal text-zinc-500">知识库</span>
          <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-normal text-zinc-400">
            <Sparkles className="size-3" aria-hidden />
            金额按区间脱敏
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <OpenjiuwenHistorySection quoteId={quoteId} showLabel={false} />

        <section className="border-t border-zinc-100 pt-3">
          <p className="mb-1.5 flex items-center gap-1 text-[12px] font-medium text-zinc-700">
            <Sparkles className="size-3.5 text-zinc-500" aria-hidden />
            问一问
          </p>
          <div className="flex gap-1.5">
            <Input
              aria-label="向知识库提问"
              value={question}
              maxLength={200}
              disabled={ask.isPending}
              onChange={event => setQuestion(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="例如：这个客户上次成交在什么价位？"
              className="h-8 text-[12px]"
            />
            <Button type="button" size="sm" className="h-8 px-2.5 text-[12px]" disabled={question.trim().length < 2 || ask.isPending} onClick={submit}>
              {ask.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : "提问"}
            </Button>
          </div>
          {ask.retry && <AiBusyRetryHint label="问答" info={ask.retry} />}
          {ask.error && (
            <p className="mt-1.5 text-[11px] text-amber-700">问答暂时不可用，可稍后重试。</p>
          )}
          {askAnswer && (
            <div className="mt-2 space-y-2 rounded-lg border border-zinc-200 bg-white px-3 py-2">
              <p className="whitespace-pre-wrap text-[12px] leading-5 text-zinc-800">{askAnswer.answer}</p>
              <p className="text-[10px] text-zinc-400">
                {askAnswer.source === "kb" ? "知识库作答" : "仅检索要点（AI 解读不可用）"} · {askAnswer.citations.length} 条引用
                {askAnswer.degraded === "embedding" ? " · 关键词回落" : ""}
                {askAnswer.degraded === "rerank" ? " · 未重排" : ""}
              </p>
              {askAnswer.citations.length > 0 && (
                <div className="space-y-0.5">
                  {askAnswer.citations.map((citation, index) => (
                    <CitationRow key={`${citation.docKey}-${index}`} citation={citation as Citation} showSnippet />
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
