import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";

/** Kept outside risk cards: the deleted card is absent even when file cleanup failed. */
export function RiskDeletionCleanup({ projectId }: { projectId: number }) {
  const query = trpc.projectRisk.deletionCleanup.useQuery({ projectId }, { staleTime: 0 });
  const retry = trpc.projectRisk.retryDeletionCleanup.useMutation();
  const [message, setMessage] = useState("");
  return <>
    {query.data?.map(row => <div key={row.riskId} className="rounded-lg border border-zinc-200 p-3 text-xs text-zinc-600">
      <p className="break-words">已删除「{row.code} {row.description}」，{row.pendingImages} 张图片的文件待清理。风险已从列表和统计移除。</p>
      <Button type="button" variant="outline" size="sm" disabled={retry.isPending} onClick={async () => {
        setMessage("");
        try {
          const result = await retry.mutateAsync({ projectId, riskId: row.riskId });
          setMessage(result.cleanupPending ? "仍有文件待清理，上传结束或存储恢复后可再次重试" : "图片文件清理完成");
          await query.refetch();
        } catch (error) { setMessage(error instanceof Error ? error.message : "清理失败，可重试"); }
      }}>重试图片清理</Button>
    </div>)}
    {(message || query.error) && <p role="status" className="text-xs text-zinc-500">{message || "暂时无法读取文件清理进度，请刷新核对"}</p>}
  </>;
}
