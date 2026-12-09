import { useRef, useState } from "react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { createBusinessId } from "@/lib/businessId";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { RiskDeletionInput } from "@contracts/riskDeletion";


export function DeleteRiskButton({ projectId, risk, onDeleted }: {
  projectId: number;
  risk: { id: number; code: string; description: string; version: number };
  onDeleted: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [snapshot, setSnapshot] = useState<RouterOutputs["projectRisk"]["deletionPreview"] | null>(null);
  const [pending, setPending] = useState<RiskDeletionInput | null>(null);
  const lock = useRef(false);
  const utils = trpc.useUtils();
  const notify = useNotify();
  const target = { projectId, riskId: risk.id };
  const remove = trpc.projectRisk.delete.useMutation({ trpc: { context: { fusionProjectId: projectId } } });

  async function inspect() {
    if (lock.current) return;
    lock.current = true;
    setOpen(true);
    setBusy(true);
    setSnapshot(null);
    setMessage("");
    setPending(null);
    setConflict(false);
    try {
      setSnapshot(await utils.projectRisk.deletionPreview.fetch(target, { staleTime: 0 }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法核对风险，请重新读取");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function submit() {
    if (!snapshot || lock.current || conflict) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const request = pending ?? { ...target, ...snapshot, operationId: createBusinessId() };
      setPending(request);
      const result = await remove.mutateAsync(request);
      setPending(null);
      setOpen(false);
      notify.success(result.cleanupPending ? "风险已删除，图片文件待清理" : "风险已删除");
      await Promise.all([
        onDeleted(),
        utils.projectRisk.deletionCleanup.invalidate({ projectId }),
        utils.projectMemory.aiReviewQueue.invalidate(),
      ]).catch(() => notify.error("删除已保存，请刷新页面查看最新数据"));
    } catch (error) {
      const code = (error as { data?: { code?: string } }).data?.code;
      setConflict(code === "CONFLICT" || code === "NOT_FOUND" || code === "FORBIDDEN");
      setMessage(error instanceof Error ? error.message : "删除结果尚未确认，请重试原提交");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return <>
    <button type="button" className="fr-remove"
      aria-label={"删除风险 " + risk.description} title="删除风险"
      disabled={busy} onClick={() => {
        if (pending) setOpen(true);
        else void inspect();
      }}>×</button>
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogContent className="sm:max-w-md" onClick={event => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>删除风险</DialogTitle>
          <DialogDescription className="break-words">
            {snapshot ? `删除「${snapshot.code} ${snapshot.description}」？` : busy ? "正在核对风险…" : "读取风险失败"}
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-zinc-500">仅删除这一项风险，其他风险、需求和任务保留。当前人员分工与风险统计同步更新，审计和整理历史保留；图片停止访问，文件在删除提交后单独清理。</p>
        {snapshot && <p className="text-xs text-zinc-500">涉及 {snapshot.peopleCount} 位人员、{snapshot.imageCount} 张图片。取消会保留全部内容。</p>}
        {message && <p role="alert" className="break-words text-sm text-red-600">{message}</p>}
        {pending && !conflict && message && <p className="text-xs text-zinc-500">结果尚未确认。重试将核对同一次删除，不会扩大范围。</p>}
        <DialogFooter>
          <Button autoFocus type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>{pending ? "收起" : "取消"}</Button>
          {conflict || !snapshot ?
            <Button type="button" disabled={busy} onClick={() => void inspect()}>重新核对</Button> :
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void submit()}>{busy ? "正在删除…" : pending ? "重试原删除" : "确认删除"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
