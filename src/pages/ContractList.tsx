import { useState } from "react";
import { useNavigate } from "react-router";
import { ChevronRight, FileSignature, Loader2, Search } from "lucide-react";
import type { ContractStatus } from "@contracts/quoteContract";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";

const STATUS_TABS: Array<{ key: ContractStatus | "all"; label: string }> = [
  { key: "all", label: "全部" },
  { key: "draft", label: "草稿" },
  { key: "finalized", label: "已定稿" },
  { key: "signed", label: "已签署" },
  { key: "void", label: "已作废" },
];

const STATUS_CLASS: Record<string, string> = {
  draft: "bg-zinc-100 text-zinc-600",
  finalized: "bg-blue-50 text-blue-700",
  signed: "bg-emerald-50 text-emerald-700",
  void: "bg-red-50 text-red-600",
};

export default function ContractList() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<ContractStatus | "all">("all");
  const [search, setSearch] = useState("");

  const list = trpc.quoteContract.list.useQuery(
    { status: tab === "all" ? undefined : tab, search: search.trim() || undefined, limit: 50 },
    { retry: false },
  );

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="flex items-center gap-2.5 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">
            <FileSignature className="h-4 w-4" aria-hidden />
            CONTRACTS
          </p>
          <h1 className="mt-2 text-[26px] font-semibold leading-tight tracking-[-0.025em] text-zinc-900">合同初稿</h1>
          <p className="mt-1.5 text-sm text-zinc-500">从报价单一键生成的合同初稿列表</p>
        </div>
        <Button variant="outline" onClick={() => navigate("/quotes")}>
          去报价单生成
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {STATUS_TABS.map(item => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={cn(
                "rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                tab === item.key ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden />
          <Input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="搜索合同号 / 客户 / 报价号"
            className="w-56 pl-8"
            aria-label="搜索合同"
            maxLength={100}
          />
        </div>
      </div>

      <Card className="overflow-hidden border-zinc-200">
        <CardContent className="p-0">
          {list.isPending ? (
            <div className="flex h-40 items-center justify-center text-sm text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 加载中…
            </div>
          ) : list.isError ? (
            <p role="alert" className="px-4 py-6 text-sm text-red-700">
              {(list.error as unknown as Error)?.message || "合同列表加载失败"}
            </p>
          ) : !list.data?.items.length ? (
            <div className="flex h-40 flex-col items-center justify-center gap-2 text-sm text-zinc-500">
              <p>还没有合同初稿</p>
              <p className="text-xs text-zinc-400">打开任一报价单，点击「生成合同初稿」即可创建</p>
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {list.data.items.map(item => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/contracts/${item.id}`)}
                    className="flex w-full flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-left transition-colors hover:bg-zinc-50 sm:flex-nowrap"
                  >
                    <span className="font-mono text-xs text-zinc-500">{item.contractNo}</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-zinc-900">{item.title}</span>
                    <span className="truncate text-xs text-zinc-500">{item.customerName}</span>
                    <span className="font-mono text-xs tabular-nums text-zinc-500">{item.totalText}</span>
                    <span className={cn("rounded-full px-2 py-0.5 text-[11px]", STATUS_CLASS[item.status] ?? "bg-zinc-100 text-zinc-600")}>
                      {item.statusLabel}
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-zinc-300" aria-hidden />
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
