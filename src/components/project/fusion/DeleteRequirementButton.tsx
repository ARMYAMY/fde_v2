import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useNotify } from "@/components/common/AppNotifications";
import { trpc } from "@/providers/trpc";
import type { Model, Requirement } from "./PlanModel";

export function DeleteRequirementButton({
  req,
  model,
}: {
  req: Requirement;
  model: Model;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const notify = useNotify();
  const utils = trpc.useUtils();
  const target = { projectId: model.projectId, requirementId: req.id };
  const preview = trpc.requirement.previewDelete.useQuery(target, {
    enabled: open,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const remove = trpc.requirement.deleteWithTasks.useMutation();
  const impact = preview.data;

  async function submit() {
    if (
      !impact ||
      impact.blockedTasks.length ||
      remove.isPending ||
      preview.isFetching
    )
      return;
    setMessage("");
    try {
      const result = await remove.mutateAsync({
        ...target,
        confirmation: impact.confirmation,
      });
      if (result.status === "changed") {
        utils.requirement.previewDelete.setData(target, result.preview);
        setMessage("需求或任务已变化，请核对最新数量和归属后重新确认。");
        return;
      }
      setOpen(false);
      notify.success(
        result.status === "deleted"
          ? `已删除需求及 ${result.taskCount} 项任务`
          : "这条需求已删除"
      );
      await Promise.all([
        model.refresh(),
        utils.delivery.getVersion.invalidate(),
        utils.delivery.trace.invalidate(),
        utils.delivery.listVersions.invalidate({ projectId: model.projectId }),
      ]).catch(() => notify.error("删除已保存，请刷新页面查看最新数据"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "删除未完成，请重试");
    }
  }

  return (
    <>
      <button
        type="button"
        className="fp-remove p15-card-remove"
        aria-label={"删除需求 " + req.title}
        disabled={model.busy}
        onClick={event => {
          event.stopPropagation();
          setMessage("");
          setOpen(true);
        }}
      >
        ×
      </button>
      <Dialog
        open={open}
        onOpenChange={next => {
          if (!remove.isPending) setOpen(next);
        }}
      >
        <DialogContent
          onClick={event => event.stopPropagation()}
          className="sm:max-w-md"
        >
          <DialogHeader>
            <DialogTitle>删除需求</DialogTitle>
            <DialogDescription>
              {preview.isFetching
                ? "正在核对需求及其所属任务…"
                : impact
                  ? `删除「${impact.title}」及其下 ${impact.taskCount} 项任务？`
                  : "读取删除范围失败"}
            </DialogDescription>
          </DialogHeader>
          {preview.error && <p role="alert">{preview.error.message}</p>}
          {message && <p role="alert">{message}</p>}
          {!!impact?.blockedTasks.length && (
            <div role="alert">
              以下任务关联多条需求，请先处理归属。
              <ul className="max-h-44 overflow-y-auto">
                {impact.blockedTasks.map(task => (
                  <li key={task.code}>
                    {task.code} · {task.title}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button
              autoFocus
              type="button"
              variant="outline"
              disabled={remove.isPending}
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            {preview.isError ? (
              <Button type="button" onClick={() => void preview.refetch()}>
                重新读取
              </Button>
            ) : (
              <Button
                type="button"
                variant="destructive"
                onClick={() => void submit()}
                disabled={
                  !impact ||
                  !!impact.blockedTasks.length ||
                  preview.isFetching ||
                  remove.isPending
                }
              >
                {remove.isPending ? "正在删除…" : "确认删除"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
