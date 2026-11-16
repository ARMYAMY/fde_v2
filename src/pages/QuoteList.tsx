import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { BookOpen, Bot, ChevronLeft, ChevronRight, FileText, Loader2, Plus, RotateCcw, Search, Settings2, Trash2 } from "lucide-react";
import { canDeleteQuoteStatus, QUOTE_DELETED_FILTER, QUOTE_STATUS_LABELS, type PriceBookRules, type QuotePresentation, type QuoteStatus } from "@contracts/quote";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../api/router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { QuoteSheetDocument } from "@/components/quote/QuoteSheetDocument";
import { QuoteGuideBanner, QuoteGuideDialog } from "@/components/quote/QuoteGuide";
import { displayPriceBookName, formatCents, formatDateTime, quoteStatusClass } from "@/lib/quote";

type RouterOutputs = inferRouterOutputs<AppRouter>;
type QuoteRow = RouterOutputs["quote"]["list"]["items"][number];

const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
const DEFAULT_PAGE_SIZE = 20;
const QUOTE_LIST_FILTER_KEYS = ["search", "status", "sort"] as const;

/** 页码较多时的省略号式页码列表：始终含首页/末页/当前页，窗口 1 页。 */
function pageWindow(current: number, totalPages: number): Array<number | "..."> {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const pages: Array<number | "..."> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) pages.push("...");
  for (let page = start; page <= end; page += 1) pages.push(page);
  if (end < totalPages - 1) pages.push("...");
  pages.push(totalPages);
  return pages;
}

/** 报价列表只负责查找历史报价；新建统一进入需求估算工作台。 */
export default function QuoteList() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get("search") ?? "";
  // "deleted" 是回收站筛选（不是业务状态）：列表默认口径永远不含已删除报价。
  const urlStatus = (searchParams.get("status") ?? "all") as QuoteStatus | "deleted" | "all";
  const urlSort = (searchParams.get("sort") ?? "updated") as "updated" | "amount";
  const urlPageSize = Number.parseInt(searchParams.get("pageSize") ?? "", 10);
  const pageSize = (PAGE_SIZE_OPTIONS as readonly number[]).includes(urlPageSize) ? urlPageSize : DEFAULT_PAGE_SIZE;
  const urlPage = Number.parseInt(searchParams.get("page") ?? "", 10);
  const requestedPage = Number.isSafeInteger(urlPage) && urlPage >= 1 ? urlPage : 1;

  const [search, setSearch] = useState(urlSearch);
  const [previewId, setPreviewId] = useState<number | null>(null);
  // 删除走二次确认：先记住待删报价，确认后才发请求。
  const [deleteTarget, setDeleteTarget] = useState<QuoteRow | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideDismissed, setGuideDismissed] = useState(() => {
    try { return localStorage.getItem("fde:quote-guide:v1") === "1"; } catch { return false; }
  });
  // 输入框与 URL 之间防抖同步（250ms）：打字过程中不反复请求。
  const appliedSearch = urlSearch;
  const debounceTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    return () => window.clearTimeout(debounceTimer.current);
  }, []);
  useEffect(() => {
    if (search.trim() === appliedSearch) return;
    window.clearTimeout(debounceTimer.current);
    debounceTimer.current = window.setTimeout(() => {
      setSearchParams(previous => {
        const next = new URLSearchParams(previous);
        if (search.trim()) next.set("search", search.trim());
        else next.delete("search");
        next.delete("page");
        return next;
      }, { replace: true });
    }, 250);
  }, [search, appliedSearch, setSearchParams]);

  function dismissGuide() {
    try { localStorage.setItem("fde:quote-guide:v1", "1"); } catch { /* 本次仍可关闭引导。 */ }
    setGuideDismissed(true);
  }

  const catalogs = trpc.quote.catalogs.list.useQuery(undefined, { retry: false });
  const companyQuery = trpc.quote.companyProfile.get.useQuery(undefined, { retry: false });
  const activeBook = catalogs.data?.find(book => book.status === "active");
  const list = trpc.quote.list.useQuery(
    {
      page: requestedPage,
      pageSize,
      status: urlStatus === "all" ? undefined : urlStatus,
      sort: urlSort,
      search: appliedSearch || undefined,
    },
    { retry: false, placeholderData: previous => previous }
  );
  const previewDetail = trpc.quote.get.useQuery({ quoteId: previewId ?? 0 }, { enabled: previewId != null, retry: false });
  const deletedCount = trpc.quote.deletedCount.useQuery(undefined, { retry: false });

  const utils = trpc.useUtils();
  const deletingQuote = trpc.quote.delete.useMutation();
  const restoringQuote = trpc.quote.restore.useMutation();
  const deletedView = urlStatus === QUOTE_DELETED_FILTER;
  const deletedTotal = deletedCount.data ?? 0;
  const mutationPending = deletingQuote.isPending || restoringQuote.isPending;

  /**
   * 删除/恢复成功后让全部列表查询失效（含其它筛选组合的缓存），再刷新当前列表与
   * 「已删除」徽标：这样切回「全部状态」时看到的是真实数据，而不是切换前的旧结果。
   */
  async function refreshAfterAction() {
    await Promise.all([utils.quote.list.invalidate(), utils.quote.deletedCount.invalidate()]);
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setActionError(null);
    try {
      await deletingQuote.mutateAsync({ quoteId: deleteTarget.id });
      setDeleteTarget(null);
      await refreshAfterAction();
    } catch (error) {
      // 服务端拒绝（如待审批不可删）时保留弹窗并展示中文原因，不静默失败。
      setActionError(error instanceof Error ? error.message : "删除失败，请稍后重试");
    }
  }

  async function restore(row: QuoteRow) {
    setActionError(null);
    try {
      await restoringQuote.mutateAsync({ quoteId: row.id });
      await refreshAfterAction();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "恢复失败，请稍后重试");
    }
  }

  const total = list.data?.total ?? 0;
  const totalPages = list.data?.totalPages ?? 1;
  // 当前页越界（如筛选后总数变少）时回落到末页并同步 URL。
  const page = Math.min(requestedPage, Math.max(totalPages, 1));
  useEffect(() => {
    if (!list.data || requestedPage === page) return;
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (page > 1) next.set("page", String(page));
      else next.delete("page");
      return next;
    }, { replace: true });
  }, [list.data, requestedPage, page, setSearchParams]);

  function changePage(target: number) {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (target > 1) next.set("page", String(target));
      else next.delete("page");
      return next;
    });
  }
  function changePageSize(value: number) {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.set("pageSize", String(value));
      next.delete("page");
      return next;
    });
  }
  function changeStatusFilter(value: QuoteStatus | "deleted" | "all") {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === "all") next.delete("status");
      else next.set("status", value);
      next.delete("page");
      return next;
    });
  }
  function changeSort(value: "updated" | "amount") {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === "updated") next.delete("sort");
      else next.set("sort", value);
      next.delete("page");
      return next;
    });
  }
  function clearFilters() {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      for (const key of QUOTE_LIST_FILTER_KEYS) next.delete(key);
      next.delete("page");
      return next;
    });
    setSearch("");
  }

  const activeFilters = Boolean(appliedSearch) || urlStatus !== "all";
  const loading = list.isLoading;
  const refreshing = list.isFetching || list.isPlaceholderData || search.trim() !== appliedSearch;
  const pageNumbers = pageWindow(page, totalPages);

  return (
    <div className="quote-theme mx-auto w-full max-w-6xl space-y-6">
      <QuotePageHeader
        eyebrow="FDE · QUOTATION"
        title="报价"
        description="新建报价从客户需求开始；这里用于查找、预览和继续处理已经保存的报价单。"
        actions={<>
          <Button variant="outline" onClick={() => setGuideOpen(true)}><BookOpen className="size-4" />使用指引</Button>
          <Button variant="ghost" size="sm" onClick={() => navigate("/quotes/agent")} className="text-zinc-500 hover:text-zinc-800"><Bot className="size-3.5" />Agent 接入</Button>
          <Button variant="ghost" size="sm" onClick={() => navigate("/quotes/price-book")} className="text-zinc-500 hover:text-zinc-800"><Settings2 className="size-3.5" />价目表</Button>
          <Button onClick={() => navigate("/quotes/builder")} disabled={!activeBook}><Plus className="size-4" />新建报价</Button>
        </>}
      />

      {!guideDismissed && (list.data?.items.length ?? 0) > 0 && (
        <QuoteGuideBanner onCreate={() => navigate("/quotes/builder")} onOpenGuide={() => setGuideOpen(true)} onDismiss={dismissGuide} />
      )}

      <section className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="grid flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem_9.5rem]">
              <div className="relative">
                <Search className="absolute left-3 top-2.5 size-4 text-zinc-500" />
                <Input value={search} onChange={event => setSearch(event.target.value)} aria-label="搜索报价编号、客户或标题" placeholder="搜索报价编号、客户或标题" className="h-10 rounded-xl border-zinc-200 pl-9" />
              </div>
              <select aria-label="按报价状态筛选" value={urlStatus} onChange={event => changeStatusFilter(event.target.value as QuoteStatus | "deleted" | "all")} className="h-10 rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                <option value="all">全部状态</option>
                {Object.entries(QUOTE_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                {/* 回收站入口：#已删除（数量徽标），轻量入口而不是新页面。 */}
                <option value="deleted">已删除{deletedTotal > 0 ? `（${deletedTotal}）` : ""}</option>
              </select>
              <select aria-label="报价排序" value={urlSort} onChange={event => changeSort(event.target.value as "updated" | "amount")} className="h-10 rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                <option value="updated">最近更新</option>
                <option value="amount">金额从高到低</option>
              </select>
            </div>
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[11px] text-zinc-500">
              <span aria-hidden className="size-1.5 rounded-full bg-red-600" />
              {activeBook ? `${displayPriceBookName(activeBook.name)} · v${activeBook.version} · ${(activeBook.rulesJson as PriceBookRules).laborRoles.length} 个角色` : catalogs.isLoading ? "价目表加载中…" : "尚未启用价目表"}
            </span>
          </div>
          {catalogs.error && <p role="alert" className="text-xs text-red-600">价目表加载失败：{catalogs.error.message}</p>}
          {actionError && !deleteTarget && (
            <p role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <span>{actionError}</span>
              <button type="button" onClick={() => setActionError(null)} className="shrink-0 text-xs text-red-600 underline underline-offset-2">知道了</button>
            </p>
          )}
          {refreshing && !loading && (
            <p role="status" className="flex items-center gap-2 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" />正在按新条件查询…</p>
          )}

          {loading ? (
            <div role="status" className="flex justify-center py-16"><Loader2 className="size-6 animate-spin text-zinc-500" /></div>
          ) : list.error ? (
            <div role="alert" className="py-16 text-center text-sm leading-6 text-red-600">报价列表加载失败：{list.error.message}<div className="mt-4"><Button size="sm" variant="outline" onClick={() => void list.refetch()}>重试</Button></div></div>
          ) : (list.data?.items.length ?? 0) === 0 && activeFilters ? (
            <div className="py-12 text-center">
              <p className="text-sm font-medium text-zinc-700">{deletedView ? "回收站是空的" : "没有匹配的报价"}</p>
              <p className="mt-1 text-sm text-zinc-500">{deletedView ? "删除的草稿报价会先放到这里，随时可以恢复。" : "试试更换搜索词或清除筛选。"}</p>
              <Button className="mt-4" size="sm" variant="outline" onClick={clearFilters}>清除筛选</Button>
            </div>
          ) : (list.data?.items.length ?? 0) === 0 ? (
            <div className="py-16 text-center">
              <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-red-50 text-red-500"><FileText className="size-5" /></span>
              <p className="text-sm font-medium text-zinc-800">还没有报价</p>
              <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-zinc-500">上传客户需求，AI 会帮你拆出工作量和报价，再逐项核对。</p>
              <Button className="mt-5" onClick={() => navigate("/quotes/builder")} disabled={!activeBook}><Plus className="size-4" />新建第一份报价</Button>
            </div>
          ) : (
            <>
              <div className="space-y-3 md:hidden">
                {list.data?.items.map((row: QuoteRow) => (
                  <article key={row.id} className="rounded-xl border border-zinc-200 bg-white">
                    {deletedView ? (
                    <div className="block rounded-t-xl p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0"><p className="break-words font-medium text-zinc-900">{row.title}</p><p className="mt-1 break-words text-sm text-zinc-500">{row.customerName}</p></div>
                        <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-1 text-xs text-zinc-500">已删除</span>
                      </div>
                      <div className="mt-4 flex items-end justify-between gap-3 border-t border-zinc-100 pt-3">
                        <div className="min-w-0 text-xs leading-5 text-zinc-500"><p className="break-all">{row.quoteNo} · v{row.currentRevisionNo}</p><p>原状态 {QUOTE_STATUS_LABELS[row.status as QuoteStatus] ?? row.status}</p></div>
                        <p className="shrink-0 text-base font-semibold tabular-nums text-zinc-500">{formatCents(row.totalCents)}</p>
                      </div>
                    </div>
                    ) : (
                    <Link to={`/quotes/${row.id}`} className="block rounded-t-xl p-4 transition hover:bg-zinc-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0"><p className="break-words font-medium text-zinc-900">{row.title}</p><p className="mt-1 break-words text-sm text-zinc-500">{row.customerName}</p></div>
                        <span className={`shrink-0 rounded-full px-2 py-1 text-xs ${quoteStatusClass[row.status as QuoteStatus] ?? "bg-zinc-100 text-zinc-600"}`}>{QUOTE_STATUS_LABELS[row.status as QuoteStatus] ?? row.status}</span>
                      </div>
                      <div className="mt-4 flex items-end justify-between gap-3 border-t border-zinc-100 pt-3">
                        <div className="min-w-0 text-xs leading-5 text-zinc-500"><p className="break-all">{row.quoteNo} · v{row.currentRevisionNo}</p><p>更新于 {formatDateTime(row.updatedAt)}</p></div>
                        <p className="shrink-0 text-base font-semibold tabular-nums text-zinc-900">{formatCents(row.totalCents)}</p>
                      </div>
                    </Link>
                    )}
                    <div className="flex justify-end gap-1 border-t border-zinc-100 px-4 py-2">
                      {deletedView ? (
                        <Button variant="outline" size="sm" className="h-9 text-sm" disabled={mutationPending} onClick={() => void restore(row)}><RotateCcw className="size-3.5" />恢复</Button>
                      ) : (
                        <>
                          <Button variant="ghost" size="sm" className="h-9 text-sm text-zinc-600 hover:bg-zinc-100" onClick={() => setPreviewId(row.id)}>快速预览</Button>
                          {canDeleteQuoteStatus(row.status) && (
                            <Button variant="ghost" size="sm" className="h-9 text-sm text-zinc-600 hover:bg-red-50 hover:text-red-700" onClick={() => { setActionError(null); setDeleteTarget(row); }}><Trash2 className="size-3.5" />删除</Button>
                          )}
                        </>
                      )}
                    </div>
                  </article>
                ))}
              </div>
              <div className="hidden md:block">
                <Table>
                  <TableHeader className="[&_th]:h-10 [&_th]:bg-zinc-50/60 [&_th]:text-[11px] [&_th]:font-medium [&_th]:uppercase [&_th]:tracking-[0.08em] [&_th]:text-zinc-500">
                    <TableRow><TableHead>报价编号</TableHead><TableHead>客户 / 标题</TableHead><TableHead>版本</TableHead><TableHead className="text-right">金额</TableHead><TableHead className="pl-5">状态</TableHead><TableHead>负责人</TableHead><TableHead>最近更新</TableHead><TableHead className="text-right">操作</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {list.data?.items.map((row: QuoteRow) => (
                      <TableRow key={row.id} className={deletedView ? "" : "cursor-pointer"} onClick={deletedView ? undefined : () => navigate(`/quotes/${row.id}`)}>
                        <TableCell className="font-mono text-xs text-zinc-500">{row.quoteNo}</TableCell>
                        <TableCell>
                          {deletedView ? (
                            <span className="font-medium text-zinc-700">{row.title}</span>
                          ) : (
                            <Link to={`/quotes/${row.id}`} onClick={event => event.stopPropagation()} className="font-medium text-zinc-900 underline-offset-4 hover:text-red-700 hover:underline focus-visible:rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600">{row.title}</Link>
                          )}
                          <p className="text-xs text-zinc-500">{row.customerName}</p>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-zinc-500">v{row.currentRevisionNo}</TableCell>
                        <TableCell className="whitespace-nowrap pr-5 text-right font-semibold tabular-nums text-zinc-900">{formatCents(row.totalCents)}</TableCell>
                        <TableCell className="whitespace-nowrap pl-5">
                          <span className={`rounded-full px-2 py-1 text-xs ${quoteStatusClass[row.status as QuoteStatus] ?? "bg-zinc-100 text-zinc-600"}`}>{QUOTE_STATUS_LABELS[row.status as QuoteStatus] ?? row.status}</span>
                          {deletedView && <span className="ml-1.5 rounded-full bg-zinc-100 px-2 py-1 text-xs text-zinc-500">已删除</span>}
                        </TableCell>
                        <TableCell className="text-xs text-zinc-500">{row.ownerName || row.ownerUsername || "-"}</TableCell>
                        <TableCell className="text-xs text-zinc-500">{formatDateTime(row.updatedAt)}</TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          {deletedView ? (
                            <Button variant="outline" size="sm" className="h-9 text-sm" disabled={mutationPending} onClick={event => { event.stopPropagation(); void restore(row); }}><RotateCcw className="size-3.5" />恢复</Button>
                          ) : (
                            <>
                              <Button variant="ghost" size="sm" className="h-9 text-sm text-zinc-600 hover:bg-zinc-100" onClick={event => { event.stopPropagation(); setPreviewId(row.id); }}>快速预览</Button>
                              {canDeleteQuoteStatus(row.status) && (
                                <Button variant="ghost" size="sm" className="ml-1 h-9 text-sm text-zinc-600 hover:bg-red-50 hover:text-red-700" onClick={event => { event.stopPropagation(); setActionError(null); setDeleteTarget(row); }}><Trash2 className="size-3.5" />删除</Button>
                              )}
                            </>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}

          {(list.data?.items.length ?? 0) > 0 && (
            <nav aria-label="报价分页" className="flex flex-col items-center justify-between gap-3 border-t pt-3 sm:flex-row">
              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <span>共 {total} 条{deletedView ? "（已删除）" : ""}</span>
                <select aria-label="每页条数" value={pageSize} onChange={event => changePageSize(Number.parseInt(event.target.value, 10))} className="h-8 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                  {PAGE_SIZE_OPTIONS.map(option => <option key={option} value={option}>{option} 条 / 页</option>)}
                </select>
              </div>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" aria-label="上一页" disabled={page <= 1} onClick={() => changePage(page - 1)}><ChevronLeft className="size-3.5" />上一页</Button>
                {totalPages > 1 && (
                  <span className="hidden items-center gap-0.5 sm:flex">
                    {pageNumbers.map((item, index) => item === "..." ? (
                      <span key={`ellipsis-${index}`} className="px-1.5 text-xs text-zinc-400">…</span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        aria-label={`第 ${item} 页`}
                        aria-current={item === page ? "page" : undefined}
                        onClick={() => changePage(item)}
                        className={`h-8 min-w-8 rounded-lg px-2 text-xs tabular-nums transition ${item === page ? "bg-zinc-900 font-medium text-white" : "text-zinc-600 hover:bg-zinc-100"}`}
                      >
                        {item}
                      </button>
                    ))}
                  </span>
                )}
                <Button variant="outline" size="sm" aria-label="下一页" disabled={page >= totalPages} onClick={() => changePage(page + 1)}>下一页<ChevronRight className="size-3.5" /></Button>
                <span className="text-xs tabular-nums text-zinc-500 sm:hidden">第 {page}/{totalPages} 页</span>
              </div>
            </nav>
          )}
        </div>
      </section>

      <Dialog open={previewId != null} onOpenChange={open => { if (!open) setPreviewId(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto p-0 sm:max-w-3xl">
          <DialogHeader className="sticky top-0 z-10 border-b border-zinc-100 bg-white/95 px-6 pb-3 pt-5 backdrop-blur">
            <DialogTitle className="text-base">{previewDetail.data?.quote.title ?? "报价单预览"}</DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2 text-xs">
              {previewDetail.data ? (
                <>
                  <span className="font-mono">{previewDetail.data.quote.quoteNo}</span>
                  <span aria-hidden className="text-zinc-300">·</span>
                  <span>{previewDetail.data.quote.customerName}</span>
                  {previewDetail.data.currentRevision && (
                    <>
                      <span aria-hidden className="text-zinc-300">·</span>
                      <span>v{previewDetail.data.currentRevision.revisionNo}</span>
                    </>
                  )}
                  <span className={`rounded-full px-2 py-0.5 text-[11px] ${quoteStatusClass[previewDetail.data.quote.status as QuoteStatus] ?? "bg-zinc-100 text-zinc-600"}`}>
                    {QUOTE_STATUS_LABELS[previewDetail.data.quote.status as QuoteStatus] ?? previewDetail.data.quote.status}
                  </span>
                </>
              ) : "正在加载报价内容…"}
            </DialogDescription>
          </DialogHeader>
          {previewDetail.isLoading ? (
            <div className="flex justify-center py-16"><Loader2 className="size-6 animate-spin text-zinc-500" /></div>
          ) : previewDetail.error ? (
            <p role="alert" className="m-6 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{previewDetail.error.message}</p>
          ) : previewDetail.data?.currentRevision ? (
            <div className="bg-[#f1f1f3] px-4 py-5 sm:px-6">
              <QuoteSheetDocument
                paper
                quote={previewDetail.data.quote}
                revision={previewDetail.data.currentRevision}
                presentation={previewDetail.data.quote.presentationJson as QuotePresentation | null}
                presentationMode="value_pack"
                company={companyQuery.data}
              />
            </div>
          ) : <p className="px-6 py-10 text-center text-sm text-zinc-500">该报价还没有可预览的版本。</p>}
          <DialogFooter className="sticky bottom-0 z-10 flex-col border-t border-zinc-100 bg-white/95 px-6 py-3 backdrop-blur sm:flex-row">
            <Button className="w-full sm:w-auto" variant="outline" onClick={() => setPreviewId(null)}>关闭</Button>
            <Button className="w-full sm:w-auto" disabled={previewId == null} onClick={() => { if (previewId != null) navigate(`/quotes/${previewId}`); }}>打开详情</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除二次确认：明确报价名称与「可从已删除恢复」，危险动作只用红色 hover。 */}
      <Dialog open={deleteTarget != null} onOpenChange={open => { if (!open && !deletingQuote.isPending) { setDeleteTarget(null); setActionError(null); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">删除这份报价？</DialogTitle>
            <DialogDescription className="text-sm leading-6 text-zinc-600">
              「{deleteTarget?.title}」{deleteTarget ? `（${deleteTarget.customerName}）` : ""}将从报价列表和统计中隐藏，
              物理数据不会删除，之后可以在状态筛选的「已删除」里恢复。
            </DialogDescription>
          </DialogHeader>
          {actionError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button variant="outline" className="w-full sm:w-auto" disabled={deletingQuote.isPending} onClick={() => { setDeleteTarget(null); setActionError(null); }}>取消</Button>
            <Button variant="ghost" className="w-full text-sm text-red-600 hover:bg-red-50 hover:text-red-700 sm:w-auto" disabled={deletingQuote.isPending} onClick={() => void confirmDelete()}>
              {deletingQuote.isPending ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <QuoteGuideDialog open={guideOpen} onOpenChange={setGuideOpen} />
    </div>
  );
}
