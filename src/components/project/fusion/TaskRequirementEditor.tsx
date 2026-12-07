import { createBusinessId } from "@/lib/businessId";
import { useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/common/AppNotifications";
import type { Requirement, Task } from "./PlanModel";
import { isBrowserProject } from "./demo/enabled";

type Snapshot = {
  valid: boolean;
  fingerprint: string;
  linkCount: number;
  requirementId: number | null;
  taskVersion: number;
  projectVersion: number;
};
type Request = {
  taskId: number;
  requirementId: number;
  previousRequirementId?: number;
  expectedVersion: number;
  expectedProjectVersion: number;
  operationId: string;
  expectedFingerprint: string;
  reason: string;
};

export function TaskRequirementEditor({
  task,
  projectId,
  requirements,
  canManage,
  disabled,
  onSaved,
}: {
  task: Task;
  projectId: number;
  requirements: Requirement[];
  canManage: boolean;
  disabled?: boolean;
  onSaved: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [hasPending, setHasPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const pending = useRef<Request | null>(null);
  const utils = trpc.useUtils();
  const notify = useNotify();
  const options = { trpc: { context: { fusionProjectId: projectId } } };
  const move = trpc.projectPlan.linkRequirement.useMutation(options);
  const repair = trpc.projectPlan.repairTaskRequirement.useMutation(options);
  const sample = isBrowserProject(projectId);
  async function inspect() {
    setOpen(true);
    setBusy(true);
    setError("");
    try {
      const [state, detail] = await Promise.all([
        utils.projectPlan.taskRequirementState.fetch(
          { taskId: task.id },
          { staleTime: 0 }
        ),
        utils.project.get.fetch({ projectId }, { staleTime: 0 }),
        utils.requirement.list.invalidate({ projectId }),
      ]);
      setSnapshot({ ...state, projectVersion: detail.project.version });
      setTarget(state.requirementId ? String(state.requirementId) : "");
      pending.current = null;
      setHasPending(false);
      setConflict(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法核对当前归属");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!snapshot || !target || lock.current || conflict) return;
    if (!snapshot.valid && (!canManage || !reason.trim())) {
      setError("历史异常需要项目负责人选择目标并填写处理原因");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      pending.current ??= {
        taskId: task.id,
        requirementId: Number(target),
        previousRequirementId: snapshot.requirementId ?? undefined,
        expectedVersion: snapshot.taskVersion,
        expectedProjectVersion: snapshot.projectVersion,
        operationId: createBusinessId(),
        expectedFingerprint: snapshot.fingerprint,
        reason: reason.trim(),
      };
      setHasPending(true);
      const input = pending.current;
      if (snapshot.valid) await move.mutateAsync(input);
      else await repair.mutateAsync(input);
      pending.current = null;
      setHasPending(false);
      setOpen(false);
      notify.success("任务归属已保存");
      await onSaved();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "保存结果尚未确认，请重试原提交"
      );
      if ((e as { data?: { code?: string } }).data?.code === "CONFLICT")
        setConflict(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  // The local sample does not represent persistent server ownership/recovery.
  if (sample) return null;
  return (
    <div
      className="col-span-full min-w-0 text-xs"
      data-task-requirement={task.id}
    >
      {!open ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          aria-label={`调整所属需求：${task.title}`}
          onClick={() => void inspect()}
        >
          调整所属需求
        </Button>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border p-2">
          {snapshot && !snapshot.valid && (
            <p className="w-full text-amber-700">
              历史归属待核对（{snapshot.linkCount}{" "}
              条关联）。由项目负责人明确选择保留的有效归属，原关联将记录在审计中。
            </p>
          )}
          <select
            className="h-9 w-full min-w-0 max-w-full flex-none rounded-md border bg-white px-2 sm:w-auto sm:flex-1"
            aria-label={`所属需求：${task.title}`}
            value={target}
            disabled={busy || hasPending || (!snapshot?.valid && !canManage)}
            onChange={e => setTarget(e.target.value)}
          >
            <option value="">选择所属需求</option>
            {requirements
              .filter(
                r =>
                  !r.deletedAt && !["proposed", "rejected"].includes(r.status)
              )
              .map(r => (
                <option key={r.id} value={r.id}>
                  {r.code} {r.title}
                </option>
              ))}
          </select>
          {snapshot && !snapshot.valid && canManage && (
            <input
              className="h-9 w-full min-w-0 max-w-full rounded-md border px-2 sm:w-auto"
              aria-label="归属处理原因"
              placeholder="说明核对依据"
              maxLength={1000}
              value={reason}
              disabled={busy || hasPending}
              onChange={e => setReason(e.target.value)}
            />
          )}
          <Button
            type="button"
            size="sm"
            disabled={
              busy ||
              conflict ||
              !snapshot ||
              !target ||
              (!snapshot.valid && !canManage)
            }
            onClick={() => void save()}
          >
            {hasPending ? "重试原提交" : "保存归属"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void inspect()}
          >
            重新核对
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            收起
          </Button>
          {error && (
            <p role="alert" className="w-full break-words text-red-600">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
