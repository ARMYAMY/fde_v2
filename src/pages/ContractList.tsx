import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { ChevronRight, FileSignature, Search, X } from "lucide-react";
import type { ContractStatus } from "@contracts/quoteContract";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { ContractEmptyArt } from "@/components/contract/ContractArtwork";
import { formatDateTime } from "@/lib/quote";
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

export default function ContractList() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<ContractStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const list = trpc.quoteContract.list.useQuery(
    { status: tab === "all" ? undefined : tab, search: debouncedSearch || undefined, limit: 50 },
    { retry: false },
  );

  const searching = debouncedSearch.length > 0;
  const items = list.data?.items ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <QuotePageHeader
        eyebrow="FDE · CONTRACTS"
        title="合同初稿"
        description="从报价单一键生成，定稿、签署与归档都收在同一处；打开任一合同可编辑条款并导出 Word / PDF。"
        actions={
          <Button variant="outline" className="gap-1.5" onClick={() => navigate("/quotes")}>
            <FileSignature className="size-3.5" aria-hidden />
            去报价单生成
          </Button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="按状态筛选合同">
          {STATUS_TABS.map(item => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => setTab(item.key)}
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
            className={cn("pl-8", search && "pr-8")}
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

      <Card className="overflow-hidden border-zinc-200 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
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
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
              {searching ? (
                <>
                  <span className="flex size-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-400">
                    <Search className="size-5" aria-hidden />
                  </span>
                  <p className="text-sm font-medium text-zinc-900">没有匹配的合同</p>
                  <p className="max-w-xs text-xs leading-5 text-zinc-500">
                    换个合同号、客户或报价号再搜，或清空搜索查看全部合同。
                  </p>
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>
                    清空搜索
                  </Button>
                </>
              ) : (
                <>
                  <ContractEmptyArt className="w-64 max-w-full" />
                  <p className="text-sm font-medium text-zinc-900">{tab === "all" ? "还没有合同初稿" : "该状态下暂无合同"}</p>
                  <p className="max-w-xs text-xs leading-5 text-zinc-500">
                    {tab === "all"
                      ? "打开任一报价单，点击「生成合同初稿」，合同会出现在这里。"
                      : "切换到「全部」查看其他状态的合同。"}
                  </p>
                  <Button size="sm" onClick={() => navigate("/quotes")}>
                    去报价单生成
                  </Button>
                </>
              )}
            </div>
          ) : (
            <ul className="contract-stagger divide-y divide-zinc-100">
              {items.map(item => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/contracts/${item.id}`)}
                    title={`最后更新：${formatDateTime(item.updatedAt)}`}
                    className="group w-full px-4 py-3.5 text-left transition-colors hover:bg-zinc-50/80 focus-visible:bg-zinc-50 focus-visible:outline-none"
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
        </CardContent>
      </Card>
    </div>
  );
}
