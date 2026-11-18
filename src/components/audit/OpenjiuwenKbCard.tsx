import { Database, Loader2, RefreshCw } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/quote";

/**
 * 「对接」Tab 的知识库卡片：文档/切块数量、同步水位、失败任务，管理员手动同步。
 * 只展示有界元数据（不含知识库正文），便于核对覆盖范围与定位卡住的那一单。
 */
export function OpenjiuwenKbCard() {
  const utils = trpc.useUtils();
  const status = trpc.openjiuwenKb.status.useQuery(undefined, { retry: false, refetchInterval: 60_000 });
  const jobs = trpc.openjiuwenKb.adminJobs.useQuery({ limit: 10 }, { retry: false, refetchInterval: 60_000 });
  const docs = trpc.openjiuwenKb.adminDocs.useQuery({ limit: 8 }, { retry: false });
  const syncNow = trpc.openjiuwenKb.syncNow.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.openjiuwenKb.status.invalidate(),
        utils.openjiuwenKb.adminJobs.invalidate(),
        utils.openjiuwenKb.adminDocs.invalidate(),
      ]);
    },
  });

  const data = status.data;
  const lastSync = data?.lastSyncedAtMs ? formatDateTime(data.lastSyncedAtMs) : "尚未同步";
  const facts = [
    ["知识库文档", data ? String(data.docs) : "—"],
    ["切块（向量）", data ? String(data.chunks) : "—"],
    ["待处理任务", data ? String(data.pendingJobs) : "—"],
    ["失败任务", data ? String(data.failedJobs) : "—"],
    ["最近同步", lastSync],
    ["AI 服务", data?.aiState ?? "—"],
    ["事件水位", data?.watermarks.find(item => item.key === "quote_events_id")?.value ?? "—"],
    ["合同水位", data?.watermarks.find(item => item.key === "quote_contracts_updated_at")?.value ?? "—"],
  ] as const;

  return (
    <Card>
      <CardContent className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-lg bg-sky-50 text-sky-600 ring-1 ring-sky-100">
              <Database className="size-4.5" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">报价知识库（写入沉淀）</h3>
              <p className="text-xs text-zinc-500">报价/合同关键节点脱敏快照 + 商汤向量；金额只存区间，成本毛利客户 PII 永不出域。</p>
            </div>
          </div>
          <span className={cn(
            "rounded-full border px-3 py-1 text-xs font-medium",
            data?.syncEnabled ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-zinc-200 bg-zinc-50 text-zinc-600",
          )}>
            {data?.syncEnabled ? "定时同步已开启" : "定时同步未开启（可手动同步）"}
          </span>
        </div>

        <div className="grid gap-x-8 gap-y-2 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-3 border-b border-zinc-100 py-1 last:border-b-0">
              <span className="text-[11px] tracking-[0.04em] text-zinc-500">{label}</span>
              <span className="truncate font-mono text-[11.5px] text-zinc-800">{value}</span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => syncNow.mutate({ batch: 20 })} disabled={syncNow.isPending}>
            {syncNow.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
            立即同步一轮
          </Button>
          <Button size="sm" variant="outline" onClick={() => void utils.openjiuwenKb.invalidate()} disabled={status.isFetching}>
            {status.isFetching ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
            刷新状态
          </Button>
          {syncNow.data && (
            <span className="text-xs text-zinc-500">
              本轮：发现 {syncNow.data.discovered} · 写入 {syncNow.data.synced} · 跳过 {syncNow.data.skipped} · 失败 {syncNow.data.failed}
            </span>
          )}
        </div>

        {syncNow.data && syncNow.data.errors.length > 0 && (
          <ul className="space-y-1 text-[11px] text-red-700">
            {syncNow.data.errors.slice(0, 5).map(error => (
              <li key={error.jobKey} className="rounded border border-red-200 bg-red-50 px-2 py-1">
                {error.jobKey}：{error.message}
              </li>
            ))}
          </ul>
        )}

        {docs.data && docs.data.length > 0 && (
          <div>
            <p className="mb-1 text-[10px] tracking-[0.08em] text-zinc-500">最近写入的快照</p>
            <div className="space-y-0.5">
              {docs.data.map(doc => (
                <div key={String(doc.docKey)} className="flex items-center justify-between gap-3 rounded px-1 py-0.5 text-[11.5px]">
                  <span className="truncate text-zinc-700">{String(doc.title)}</span>
                  <span className="shrink-0 text-zinc-400">{String(doc.status)} · {String(doc.amountBandLabel)} · {doc.chunkCount as number} 块</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {jobs.data && jobs.data.length > 0 && (
          <div>
            <p className="mb-1 text-[10px] tracking-[0.08em] text-zinc-500">待处理 / 失败任务（最近 10 条）</p>
            <div className="space-y-0.5">
              {jobs.data.map(job => (
                <div key={String(job.jobKey)} className="flex items-center justify-between gap-3 rounded px-1 py-0.5 text-[11.5px]">
                  <span className="truncate font-mono text-zinc-700">{String(job.jobKey)}</span>
                  <span className={cn("shrink-0", String(job.status) === "failed" ? "text-red-700" : "text-zinc-500")}>
                    {String(job.status)} · 第 {job.attempts as number} 次{job.lastError ? ` · ${String(job.lastError).slice(0, 60)}` : ""}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {!data?.syncEnabled && (
          <p className="text-[11px] leading-5 text-zinc-500">
            生产环境需显式设置 <code className="rounded bg-zinc-100 px-1">FEATURE_OPENJIUWEN_KB_SYNC=true</code> 才会定时同步；
            手动同步只跑一轮（默认 20 条），会消耗商汤向量额度。
          </p>
        )}
      </CardContent>
    </Card>
  );
}
