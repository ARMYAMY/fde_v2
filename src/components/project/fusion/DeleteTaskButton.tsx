import { useRef, useState } from "react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { createBusinessId } from "@/lib/businessId";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TaskDeletionInput } from "@contracts/taskDeletion";
import type { Model, Task } from "./PlanModel";

export function DeleteTaskButton({ task, model }: { task: Task; model: Model }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [snapshot, setSnapshot] = useState<RouterOutputs["projectPlan"]["previewDeleteTask"] | null>(null);
  const [pending, setPending] = useState<TaskDeletionInput | null>(null);
  const lock = useRef(false);
  const utils = trpc.useUtils();
  const notify = useNotify();
  const target = { projectId: model.projectId, taskId: task.id };
  const remove = trpc.projectPlan.deleteTask.useMutation({ trpc: { context: { fusionProjectId: model.projectId } } });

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
      setSnapshot(await utils.projectPlan.previewDeleteTask.fetch(target, { staleTime: 0 }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法核对任务，请重新读取");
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
      await remove.mutateAsync(request);
      setPending(null);
      setOpen(false);
      notify.success("任务已删除");
      await Promise.all([
        model.refresh(),
        utils.projectPlan.eventHistory.invalidate({ itemId: task.id }),
        utils.projectMemory.aiReviewQueue.invalidate(),
        utils.delivery.trace.invalidate(),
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
    <button type="button" className="fp-remove p15-card-remove"
      aria-label={"删除任务 " + task.title} title="删除任务"
      disabled={model.busy || busy} onClick={() => {
        if (pending) setOpen(true);
        else void inspect();
      }}>×</button>
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogContent className="sm:max-w-md" onClick={event => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>删除任务</DialogTitle>
          <DialogDescription className="break-words">
            {snapshot ? `删除「${snapshot.code} ${snapshot.title}」？` : busy ? "正在核对任务…" : "读取任务失败"}
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-zinc-500">仅删除这一项任务，所属需求和其他任务保留。任务数量及计划视图将同步更新，审计和已确认的整理历史继续保留。</p>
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
