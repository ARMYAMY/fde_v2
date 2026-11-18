import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ChevronRight, History, Loader2 } from "lucide-react";
import { PriceBookRulesSchema, type PriceBookRules } from "@contracts/quote";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { PriceBookEditor } from "@/components/quote/PriceBookEditor";
import { PriceBookHistoryDialog } from "@/components/quote/PriceBookHistoryDialog";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { QuotePriceBookArtwork } from "@/components/quote/QuotePriceBookArtwork";
import { formatDateTime, displayPriceBookName } from "@/lib/quote";

/** 价目表独立页：销售随时查阅费率，管理员直接修改并启用新版本。 */
export default function QuotePriceBook() {
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const catalogs = trpc.quote.catalogs.list.useQuery(undefined, { retry: false });
  const [selectedBookId, setSelectedBookId] = useState<number | null>(null);
  const [draft, setDraft] = useState<PriceBookRules | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [error, setError] = useState("");
  const editorRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const notify = useNotify();

  const activeBook = catalogs.data?.find(book => book.status === "active");
  const selectedBook = useMemo(
    () => catalogs.data?.find(book => book.id === selectedBookId) ?? activeBook,
    [activeBook, catalogs.data, selectedBookId]
  );
  const viewingHistory = Boolean(selectedBook && activeBook && selectedBook.id !== activeBook.id);
  const latestHistorical = catalogs.data?.find(book => book.id !== activeBook?.id);
  const rules = draft ?? (activeBook?.rulesJson ? PriceBookRulesSchema.parse(activeBook.rulesJson) : null);

  const saveBook = trpc.quote.catalogs.save.useMutation();
  const activateBook = trpc.quote.catalogs.activate.useMutation();
  const saving = saveBook.isPending || activateBook.isPending;

  function selectBook(id: number) {
    const book = catalogs.data?.find(item => item.id === id);
    if (!book) return;
    setSelectedBookId(id);
    setDraft(PriceBookRulesSchema.parse(book.rulesJson));
    setError("");
  }

  function loadHistoryIntoEditor(id: number) {
    selectBook(id);
    setHistoryOpen(false);
    // 滚到版本提示条而不是编辑器顶部，避免提示被顶栏/滚动一起带出视口。
    window.requestAnimationFrame(() => {
      const target = bannerRef.current ?? editorRef.current;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function backToActive() {
    setSelectedBookId(null);
    setDraft(null);
    setError("");
  }

  async function save() {
    if (!draft || !isAdmin) return;
    setError("");
    const parsed = PriceBookRulesSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues.map(issue => `${issue.path.join(".")}：${issue.message}`).join("；"));
      return;
    }
    try {
      const saved = await saveBook.mutateAsync({ name: selectedBook?.name, rules: parsed.data, note: "更新角色费率与核算参数" });
      await activateBook.mutateAsync({ priceBookId: saved.id });
      await catalogs.refetch();
      // 价目表更新后，修订对话框会按新价目表重算预览（preview 为 POST mutation，无 query 缓存可失效）。
      setSelectedBookId(saved.id);
      setDraft(null);
      notify.success("价目表已保存并启用", "新报价将使用这份价目表。", { dedupeKey: "price-book-saved" });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "保存失败，请稍后重试。";
      setError(message);
      notify.error("价目表保存失败", message, { dedupeKey: "price-book-save-failed" });
    }
  }

  return (
    <div className="quote-theme mx-auto w-full max-w-5xl space-y-6 pb-8">
      <QuotePageHeader
        onBack={() => navigate("/quotes")}
        eyebrow="FDE · RATE CARD"
        title="价目表"
        description="人力、硬件、云与 Token、软件 License 与差旅四大类价目，以及税费红线，都集中在这里；销售查价、估算和报价都以这份基线为准。"
        actions={activeBook && (
          <span className="inline-flex flex-wrap items-center gap-2 rounded-full border border-zinc-200 bg-white px-3.5 py-2 text-xs text-zinc-500 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
            <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
            <span className="font-medium text-zinc-800">生效中</span>
            <span className="text-zinc-300">|</span>
            {displayPriceBookName(activeBook.name)} v{activeBook.version}
            {activeBook.activatedAt && <span className="text-zinc-500">{formatDateTime(activeBook.activatedAt)}</span>}
          </span>
        )}
      />

      {catalogs.isLoading ? (
        <div role="status" className="flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-white py-20 text-sm text-zinc-500"><Loader2 className="size-4 animate-spin" />正在加载价目表…</div>
      ) : catalogs.error ? (
        <div role="alert" className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600"><p>暂时未能加载价目表，请重试。</p><Button variant="outline" onClick={() => void catalogs.refetch()}>重新加载</Button></div>
      ) : !rules ? (
        <div className="rounded-2xl border border-zinc-200 bg-white px-6 pb-12 pt-4 text-center">
          <QuotePriceBookArtwork className="mx-auto -mt-1 w-full max-w-3xl select-none" />
          <p className="text-sm font-medium text-zinc-800">还没有启用中的价目表</p>
          <p className="mx-auto mt-1.5 max-w-md text-sm leading-6 text-zinc-500">请管理员先保存并启用一份价目表；启用后销售查价、估算和报价都会以这份基线为准。</p>
        </div>
      ) : (
        <>
          {!isAdmin && <p className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs leading-5 text-zinc-500">当前为只读视图。需要调整费率或红线，请联系管理员。</p>}
          {viewingHistory && selectedBook && (
            <div ref={bannerRef} className="flex scroll-mt-16 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs leading-5 text-amber-900">
              <History className="size-3.5 text-amber-600" aria-hidden />
              <span className="font-medium">正在查看 v{selectedBook.version} 历史版本</span>
              <span className="text-amber-700">{selectedBook.activatedAt ? `${formatDateTime(selectedBook.activatedAt)} 启用` : "未记录启用时间"} · 当前生效 v{activeBook?.version}</span>
              <span className="w-full text-amber-700 sm:w-auto">基于此版本编辑并保存会生成新版本，历史报价仍按原版本计价。</span>
              <button type="button" onClick={backToActive} className="font-medium underline underline-offset-2 hover:text-amber-950 sm:ml-auto">回到生效版本</button>
            </div>
          )}
          <div ref={editorRef}>
            <PriceBookEditor key={selectedBook?.id ?? "active"} value={rules} onChange={value => { setDraft(value); setError(""); }} disabled={saving} onSave={save} canEdit={isAdmin} />
          </div>
          {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm leading-6 text-red-700">{error}</p>}

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3">
            <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-red-50 text-red-600"><History className="size-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-zinc-900">
                历史版本
                <span className="ml-1.5 text-xs font-normal text-zinc-500">共 {(catalogs.data ?? []).length} 份</span>
              </p>
              <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
                {latestHistorical
                  ? `上一版 v${latestHistorical.version} · ${latestHistorical.activatedAt ? formatDateTime(latestHistorical.activatedAt) : "启用时间未记录"}；可查看每版费率与红线`
                  : "除当前生效版本外暂无历史版本"}
              </p>
            </div>
            <Button variant="outline" size="sm" className="h-8 shrink-0 rounded-lg px-3 text-xs" onClick={() => setHistoryOpen(true)}>
              查看历史版本<ChevronRight className="size-3.5" />
            </Button>
          </div>

          {catalogs.data && catalogs.data.length > 0 && (
            <PriceBookHistoryDialog
              books={catalogs.data}
              activeBookId={activeBook?.id ?? null}
              canLoad={isAdmin}
              open={historyOpen}
              onOpenChange={setHistoryOpen}
              onLoadIntoEditor={loadHistoryIntoEditor}
            />
          )}
        </>
      )}
    </div>
  );
}
