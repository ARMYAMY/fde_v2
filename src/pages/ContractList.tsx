import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import type { ContractStatus } from "@contracts/quoteContract";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { ContractEmptyArt, ContractSearchSpotArt } from "@/components/contract/ContractArtwork";
import { ContractKpiGlyph } from "@/components/contract/ContractKpiGlyphs";
import { ContractGuideBanner } from "@/components/contract/ContractGuide";
import { formatCents, formatDateTime } from "@/lib/quote";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";

const STATUS_TABS: Array<{ key: ContractStatus | "all"; label: string }> = [
  { key: "all", label: "全部" },
  { key: "draft", label: "草稿" },
  { key: "finalized", label: "已定稿" },
  { key: "signed", label: "已签署" },
  { key: "void", label: "已作废" },
];

/** 状态胶囊：与报价 v4 规范同族，补 ring 与状态点。 */
const STATUS_CLASS: Record<string, string> = {
  draft: "bg-zinc-100 text-zinc-600 ring-zinc-200",
  finalized: "bg-blue-50 text-blue-700 ring-blue-200",
  signed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  void: "bg-red-50 text-red-600 ring-red-200",
};
const STATUS_DOT: Record<string, string> = {
  draft: "bg-zinc-400",
  finalized: "bg-blue-500",
  signed: "bg-emerald-500",
  void: "bg-red-500",
};

/** 列表时间：MM-DD HH:mm（同年省略年份，完整时间放 title 悬停）。 */
function formatShort(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString("zh-CN", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset", STATUS_CLASS[status] ?? "bg-zinc-100 text-zinc-600 ring-zinc-200")}>
      <span aria-hidden className={cn("size-1.5 rounded-full", STATUS_DOT[status] ?? "bg-zinc-400")} />
      {label}
    </span>
  );
}

/** 列表接口只回显格式化的「¥1,234.00」，统计时回读为分；"—"（金额待生成）按 0 计。 */
function parseMoneyTextToCents(text: string): number {
  const numeric = Number(text.replace(/[^\d.-]/g, ""));
  return Number.isFinite(numeric) ? Math.round(numeric * 100) : 0;
}

export default function ContractList() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<ContractStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [guideDismissed, setGuideDismissed] = useState(() => {
    try { return localStorage.getItem("fde:contract-guide:v1") === "1"; } catch { return false; }
  });
  /** 游标分页：接口按 id 倒序回 nextCursor，页内缓存游标即可「上一页」。 */
  const [pageSize, setPageSize] = useState(10);
  const [pageCursors, setPageCursors] = useState<Array<number | undefined>>([undefined]);

  function dismissGuide() {
    try { localStorage.setItem("fde:contract-guide:v1", "1"); } catch { /* 本次仍可关闭引导。 */ }
    setGuideDismissed(true);
  }

  // 搜索词防抖生效时同步回到第一页（一次 setState 序列，不产生额外级联渲染）
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPageCursors([undefined]);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  /** 筛选/每页条数变化时在事件处理里直接重置回第一页。 */
  const resetToFirstPage = () => setPageCursors([undefined]);

  const list = trpc.quoteContract.list.useQuery(
    {
      status: tab === "all" ? undefined : tab,
      search: debouncedSearch || undefined,
      limit: pageSize,
      cursor: pageCursors[pageCursors.length - 1],
    },
    { retry: false },
  );

  const nextCursor = list.data?.nextCursor ?? null;
  const hasMore = nextCursor != null;
  const page = pageCursors.length; // 第 1 页起，pageCursors 长度即当前页号
  const goNext = () => {
    if (nextCursor == null) return;
    setPageCursors(previous => [...previous, nextCursor]);
  };
  const goPrev = () => {
    if (pageCursors.length <= 1) return;
    setPageCursors(previous => previous.slice(0, -1));
  };

  const searching = debouncedSearch.length > 0;
  const items = list.data?.items ?? [];

  // 顶部统计：独立查询全量合同（不受当前筛选影响），口径与报价列表统计条一致
  const stats = trpc.quoteContract.list.useQuery({ limit: 100 }, { retry: false });
  const statsItems = stats.data?.items ?? [];
  const statsAll = statsItems.length;
  const statsDraft = statsItems.filter(item => item.status === "draft").length;
  const statsSigned = statsItems.filter(item => item.status === "signed").length;
  const statsTotalCents = statsItems.reduce((sum, item) => sum + parseMoneyTextToCents(item.totalText), 0);

  return (
    <div className="quote-theme -mx-4 -my-4 bg-zinc-100/80 px-6 py-8 lg:-mx-6 lg:-my-6">
      <div className="mx-auto w-full max-w-6xl">
      <div className="mb-5">
        <QuotePageHeader
          eyebrow="FDE · CONTRACTS"
          title="合同初稿"
          description="从报价单一键生成，定稿、签署与归档都收在同一处；打开任一合同可编辑条款并导出 Word / PDF。"
          actions={
            <Button variant="outline" className="gap-1.5" onClick={() => navigate("/quotes")}>
              <GameIcon svg={presetIconSvg.contracts} size={14} />
              去报价单生成
            </Button>
          }
        />
      </div>

      {!guideDismissed && (
        <div className="mb-4">
          <ContractGuideBanner onOpenGuide={dismissGuide} onDismiss={dismissGuide} />
        </div>
      )}

      {/* 合同总览：与报价列表统计条同规格，右侧微型 SVG 只做语义提示 */}
      <section aria-label="合同总览" className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-xs">
          <ContractKpiGlyph variant="total" className="pointer-events-none absolute right-3 top-1/2 hidden w-16 -translate-y-1/2 select-none xl:block" />
          <p className="text-[11px] font-medium tracking-[0.02em] text-zinc-500">全部合同</p>
          <p className="mt-1.5 text-lg font-semibold tabular-nums text-zinc-900">{stats.data ? statsAll : "—"}</p>
          <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">全部合同，不受筛选影响</p>
        </div>
        <div className="relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-xs">
          <ContractKpiGlyph variant="draft" className="pointer-events-none absolute right-3 top-1/2 hidden w-16 -translate-y-1/2 select-none xl:block" />
          <p className="text-[11px] font-medium tracking-[0.02em] text-zinc-500">草稿</p>
          <p className="mt-1.5 text-lg font-semibold tabular-nums text-zinc-900">{stats.data ? statsDraft : "—"}</p>
          <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">尚未定稿的合同</p>
        </div>
        <div className="relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-xs">
          <ContractKpiGlyph variant="signed" className="pointer-events-none absolute right-3 top-1/2 hidden w-16 -translate-y-1/2 select-none xl:block" />
          <p className="text-[11px] font-medium tracking-[0.02em] text-zinc-500">已签署</p>
          <p className="mt-1.5 text-lg font-semibold tabular-nums text-zinc-900">{stats.data ? statsSigned : "—"}</p>
          <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">双方签署完成的合同</p>
        </div>
        <div className="relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-xs">
          <ContractKpiGlyph variant="amount" className="pointer-events-none absolute right-3 top-1/2 hidden w-16 -translate-y-1/2 select-none xl:block" />
          <p className="text-[11px] font-medium tracking-[0.02em] text-zinc-500">累计合同总额（含税）</p>
          <p className="mt-1.5 text-lg font-semibold tabular-nums text-zinc-900">{stats.data ? formatCents(statsTotalCents) : "¥0.00"}</p>
          <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">按合同总额累计</p>
        </div>
      </section>

      {/* 主卡：筛选条在卡内顶栏（与报价列表同位置），列表在下方分层 */}
      <Card className="gap-0 overflow-hidden rounded-2xl border-zinc-200/80 py-0 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 bg-zinc-50/50 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="按状态筛选合同">
            {STATUS_TABS.map(item => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                onClick={() => { setTab(item.key); resetToFirstPage(); }}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200",
                  tab === item.key ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
            <Input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="搜索合同号 / 客户 / 报价号"
              className={cn("h-9 rounded-lg border-zinc-200 bg-white pl-8 text-sm", search && "pr-8")}
              aria-label="搜索合同"
              maxLength={100}
            />
            {search && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            )}
          </div>
        </div>
        <CardContent className="p-0">
          {list.isPending ? (
            <div className="divide-y divide-zinc-100">
              {[0, 1, 2].map(row => (
                <div key={row} className="flex flex-col gap-2 px-4 py-4 sm:grid sm:grid-cols-[8.5rem_minmax(0,1fr)_7rem_6rem_1rem] sm:items-center sm:gap-4">
                  <div className="h-3 w-32 rounded bg-zinc-100" />
                  <div className="h-3.5 w-2/3 rounded bg-zinc-100" />
                  <div className="h-3 w-20 rounded bg-zinc-100 sm:justify-self-end" />
                </div>
              ))}
            </div>
          ) : list.isError ? (
            <p role="alert" className="px-4 py-6 text-sm text-red-700">
              {(list.error as unknown as Error)?.message || "合同列表加载失败"}
            </p>
          ) : !items.length ? (
            searching ? (
              <div className="px-6 py-10 text-center">
                <ContractSearchSpotArt className="mx-auto mb-1 w-36 select-none" />
                <p className="text-sm font-medium text-zinc-900">没有匹配的合同</p>
                <p className="mx-auto mt-1 max-w-xs text-xs leading-5 text-zinc-500">
                  换个合同号、客户或报价号再搜，或清空搜索查看全部合同。
                </p>
                <Button className="mt-4" size="sm" variant="outline" onClick={() => setSearch("")}>
                  清空搜索
                </Button>
              </div>
            ) : (
              /* 空状态与报价列表同款「文案在左、插画在右」一行式，插画不再单独占一块横幅 */
              <div className="px-6 py-8">
                <div className="flex flex-col-reverse items-center gap-5 md:flex-row md:items-center md:justify-between md:gap-8">
                  <div className="max-w-sm text-center md:text-left">
                    <p className="text-lg font-semibold text-zinc-900">{tab === "all" ? "还没有合同初稿" : "该状态下暂无合同"}</p>
                    <p className="mt-1.5 text-sm leading-6 text-zinc-500">
                      {tab === "all"
                        ? "打开任一报价单，点击「生成合同初稿」，定稿、签署、归档都在这里完成。"
                        : "切换到「全部」查看其他状态的合同。"}
                    </p>
                    <Button className="mt-4" size="sm" onClick={() => navigate("/quotes")}>
                      去报价单生成
                    </Button>
                  </div>
                  <ContractEmptyArt className="w-full max-w-[300px] select-none md:w-auto md:min-w-0 md:max-w-[420px] md:flex-1" />
                </div>
              </div>
            )
          ) : (
            <ul className="contract-stagger divide-y divide-zinc-100">
              {items.map(item => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/contracts/${item.id}`)}
                    title={`最后更新：${formatDateTime(item.updatedAt)}`}
                    className="contract-row group w-full px-4 py-3.5 text-left transition-colors hover:bg-zinc-50/80 focus-visible:bg-zinc-50 focus-visible:outline-none"
                  >
                    {/* 手机：三行堆叠，标题独占一行 */}
                    <div className="flex flex-col gap-1.5 sm:hidden">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] tabular-nums text-zinc-500">{item.contractNo}</span>
                        <StatusBadge status={item.status} label={item.statusLabel} />
                      </div>
                      <p className="truncate text-[13.5px] font-medium text-zinc-900">{item.title}</p>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-xs text-zinc-500">
                          {item.customerName} · {item.ownerName}
                        </span>
                        <span className="shrink-0 font-mono text-[13px] font-medium tabular-nums text-zinc-900">{item.totalText}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                        <span className="truncate">报价 {item.quoteNo}</span>
                        <span className="shrink-0 tabular-nums">更新 {formatShort(item.updatedAt)}</span>
                      </div>
                    </div>

                    {/* 桌面：横向对齐 */}
                    <div className="hidden sm:grid sm:grid-cols-[8.5rem_minmax(0,1fr)_7rem_6rem_1rem] sm:items-center sm:gap-4">
                      <span className="font-mono text-[11px] tabular-nums text-zinc-500">{item.contractNo}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-medium text-zinc-900">{item.title}</span>
                        <span className="mt-0.5 block truncate text-[11px] text-zinc-500">
                          {item.customerName} · 报价 {item.quoteNo} · 负责人 {item.ownerName} · 更新 {formatShort(item.updatedAt)}
                        </span>
                      </span>
                      <span className="text-right font-mono text-[12.5px] font-medium tabular-nums text-zinc-900">{item.totalText}</span>
                      <span className="justify-self-end">
                        <StatusBadge status={item.status} label={item.statusLabel} />
                      </span>
                      <span className="flex justify-end">
                        <ChevronRight className="size-4 text-zinc-300 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-500" aria-hidden />
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {/* 分页：与报价列表同款结构（共 N 条 + 每页条数 + 上一页/下一页）；合同接口是 id 倒序游标式，没有总数，所以不显示数字页码 */}
          {items.length > 0 && !list.isPending && (
            <nav aria-label="合同分页" className="flex flex-col items-center justify-between gap-3 border-t border-zinc-100 px-5 py-3 sm:flex-row">
              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <span className="tabular-nums">第 {page} 页 · 本页 {items.length} 条</span>
                <select
                  aria-label="每页条数"
                  value={pageSize}
                  onChange={event => { setPageSize(Number.parseInt(event.target.value, 10)); resetToFirstPage(); }}
                  className="h-8 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100"
                >
                  {[10, 20, 50].map(option => (
                    <option key={option} value={option}>{option} 条 / 页</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" aria-label="上一页" disabled={page <= 1 || list.isFetching} onClick={goPrev}>
                  <ChevronLeft className="size-3.5" />上一页
                </Button>
                <Button variant="outline" size="sm" aria-label="下一页" disabled={!hasMore || list.isFetching} onClick={goNext}>
                  下一页<ChevronRight className="size-3.5" />
                </Button>
              </div>
            </nav>
          )}
        </CardContent>
      </Card>
      </div>
    </div>
  );
}
