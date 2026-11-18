import { useDeferredValue, useState } from "react";
import { Link } from "react-router";
import { Brain, Loader2, Search, Trash2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { QuoteSpotArtwork } from "@/components/quote/QuoteSpotArtwork";
import { useConfirm } from "@/components/common/AppConfirm";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/quote";

const KIND_LABELS = {
  feedback: "客户反馈",
  outcome: "成交结果",
} as const;

const KIND_STYLES = {
  feedback: "bg-amber-50 text-amber-700",
  outcome: "bg-emerald-50 text-emerald-700",
} as const;

type MemoryKind = keyof typeof KIND_LABELS;

interface QuoteMemoryPanelProps {
  quoteId: number;
  revisionNo?: number | null;
  viewerId?: number;
  isAdmin?: boolean;
}

/**
 * 报价经验/结果记忆面板。团队共享：所有成员都能检索和补充，删除仅限作者或管理员。
 * 独立组件，可从 QuoteDetail 直接挂载。
 */
export function QuoteMemoryPanel({ quoteId, revisionNo, viewerId, isAdmin = false }: QuoteMemoryPanelProps) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const [kind, setKind] = useState<MemoryKind>("feedback");
  const [content, setContent] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | MemoryKind>("all");
  const deferredSearch = useDeferredValue(searchTerm.trim());

  const notes = trpc.quoteMemory.search.useQuery(
    { quoteId, limit: 20, kind: kindFilter === "all" ? undefined : kindFilter },
    { retry: false }
  );
  const related = trpc.quoteMemory.search.useQuery(
    { query: deferredSearch || undefined, limit: 10 },
    { enabled: deferredSearch.length > 0, retry: false }
  );

  const remove = trpc.quoteMemory.remove.useMutation({
    onSuccess: async () => {
      await utils.quoteMemory.search.invalidate();
    },
  });

  const add = trpc.quoteMemory.add.useMutation({
    onSuccess: async () => {
      await utils.quoteMemory.search.invalidate();
      setContent("");
    },
  });

  const submitting = add.isPending;
  const canSubmit = content.trim().length > 0 && content.trim().length <= 4000;

  function submit() {
    if (!canSubmit) return;
    add.mutate({
      quoteId,
      revisionNo: revisionNo ?? undefined,
      kind,
      content: content.trim(),
    });
  }

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Brain className="h-4 w-4 text-zinc-500" />
          报价经验与结果记忆
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-normal text-zinc-500">团队共享</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50/60 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="记忆类型"
                value={kind}
                onChange={event => setKind(event.target.value as MemoryKind)}
                disabled={submitting}
                className="h-9 rounded-md border bg-white px-3 text-sm"
              >
                <option value="feedback">{KIND_LABELS.feedback}</option>
                <option value="outcome">{KIND_LABELS.outcome}</option>
              </select>
              <span className="text-xs text-zinc-500">
                关联当前版本 {revisionNo != null ? `v${revisionNo}` : "（未指定）"}
              </span>
            </div>
            <Textarea
              value={content}
              onChange={event => setContent(event.target.value)}
              placeholder={
                kind === "feedback"
                  ? "例如：客户认为实施费偏高，希望分两期；对 3 年 TCO 更敏感"
                  : "例如：成交，最终折扣 5%，客户选择 30 席位 / 12 个月"
              }
              maxLength={4000}
              disabled={submitting}
              className="min-h-20 bg-white"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-500">{content.trim().length} / 4000</span>
              <Button size="sm" onClick={submit} disabled={!canSubmit || submitting}>
                {submitting && <Loader2 className="animate-spin" />}
                记录记忆
              </Button>
            </div>
            {add.error && (
              <p role="alert" className="text-sm text-red-600">
                保存失败：{add.error.message}
              </p>
            )}
          </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-zinc-800">本报价记忆 <span className="ml-1 text-[11px] font-normal text-zinc-500">全团队可见</span></p>
            <div className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1">
              {([["all", "全部"], ["feedback", "客户反馈"], ["outcome", "成交结果"]] as const).map(([value, label]) => (
                <button key={value} type="button" onClick={() => setKindFilter(value as "all" | MemoryKind)} aria-pressed={kindFilter === value} className={`rounded-md px-2.5 py-1 text-xs ${kindFilter === value ? "bg-white font-medium text-zinc-900 shadow-sm" : "text-zinc-500 hover:text-zinc-800"}`}>{label}</button>
              ))}
            </div>
          </div>
          {notes.isLoading ? (
            <div className="flex items-center gap-2 py-3 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载中
            </div>
          ) : notes.error ? (
            <p role="alert" className="text-sm text-red-600">
              读取失败：{notes.error.message}
            </p>
          ) : (
            <div className="space-y-2">
              {(notes.data ?? []).map(note => (
                <MemoryNote
                  key={note.id}
                  note={note}
                  showQuote={false}
                  currentQuoteId={quoteId}
                  onDelete={note.quoteId === quoteId && (isAdmin || viewerId === note.createdBy) ? () => {
                    void confirmDialog({
                      title: "删除这条报价记忆？",
                      description: "删除后无法恢复。",
                      confirmLabel: "确认删除",
                      tone: "danger",
                      icon: Trash2,
                    }).then(confirmed => {
                      if (confirmed) remove.mutate({ id: note.id });
                    });
                  } : undefined}
                  deleting={remove.isPending}
                />
              ))}
              {(notes.data?.length ?? 0) === 0 && (
                <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-center">
                  <QuoteSpotArtwork variant="memory" className="mx-auto mb-1.5 w-32 select-none" />
                  <p className="text-sm text-zinc-500">
                    {kindFilter === "all" ? "暂无反馈或结果记录。" : `暂无${KIND_LABELS[kindFilter]}记录。`}
                  </p>
                </div>
              )}
            </div>
          )}
          {remove.error && <p role="alert" className="text-sm text-red-600">删除失败：{remove.error.message}</p>}
        </div>

        <div className="space-y-2 border-t pt-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-medium text-zinc-800">检索相关经验</p>
            <div className="relative w-full sm:max-w-sm">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <Input
                value={searchTerm}
                onChange={event => setSearchTerm(event.target.value)}
                placeholder="按反馈内容、客户、报价号检索"
                maxLength={200}
                className="pl-8"
              />
            </div>
          </div>
          {deferredSearch.length > 0 && (
            related.isLoading ? (
              <div className="flex items-center gap-2 py-3 text-sm text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" /> 检索中
              </div>
            ) : related.error ? (
              <p role="alert" className="text-sm text-red-600">
                检索失败：{related.error.message}
              </p>
            ) : (related.data?.length ?? 0) === 0 ? (
              <p className="py-3 text-sm text-zinc-500">没有匹配的经验记录。</p>
            ) : (
              <div className="space-y-2">
                {related.data?.map(note => (
                  <MemoryNote key={note.id} note={note} showQuote currentQuoteId={quoteId} />
                ))}
              </div>
            )
          )}
        </div>
      </CardContent>
    </Card>
  );
}

interface MemoryNoteView {
  id: number;
  quoteId: number;
  revisionNo: number | null;
  kind: string;
  content: string;
  createdBy: number;
  createdAt: number;
  creatorName: string | null;
  quoteNo: string;
  quoteTitle: string;
  customerName: string;
}

function MemoryNote({
  note,
  showQuote,
  currentQuoteId,
  onDelete,
  deleting,
}: {
  note: MemoryNoteView;
  showQuote: boolean;
  currentQuoteId: number;
  onDelete?: () => void;
  deleting?: boolean;
}) {
  const isCurrentQuote = note.quoteId === currentQuoteId;
  return (
    <article className="rounded-lg border border-zinc-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
            KIND_STYLES[note.kind as MemoryKind] ?? "bg-zinc-100 text-zinc-600"
          }`}
        >
          {KIND_LABELS[note.kind as MemoryKind] ?? note.kind}
        </span>
        {note.revisionNo != null && <span className="text-[11px] text-zinc-500">v{note.revisionNo}</span>}
        {showQuote && (
          isCurrentQuote ? (
            <span className="text-[11px] text-zinc-500">当前报价</span>
          ) : (
            <Link to={`/quotes/${note.quoteId}`} className="text-[11px] text-red-600 hover:underline">
              {note.quoteNo} · {note.quoteTitle}
            </Link>
          )
        )}
        <span className="ml-auto flex items-center gap-2 text-[11px] text-zinc-500">
          {note.creatorName || `用户 #${note.createdBy}`} · {formatDateTime(new Date(note.createdAt))}
          {onDelete && (
            <button type="button" onClick={onDelete} disabled={deleting} aria-label="删除这条记忆" className="rounded p-1 text-zinc-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50">
              {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            </button>
          )}
        </span>
      </div>
      {showQuote && (
        <p className="mt-1 text-[11px] text-zinc-500">客户：{note.customerName}</p>
      )}
      <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-700">{note.content}</p>
    </article>
  );
}
