import { useRef, useState } from "react";
import { createBusinessId } from "@/lib/businessId";
import { trpc } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import type { Model, Requirement } from "@/components/project/fusion/PlanModel";

export function useTaskCreation(model: Model, req: Requirement, stage: string) {
  const notify = useNotify();
  const [newTaskId, setNewTaskId] = useState<number>();
  const mutationOptions = {
    trpc: { context: { fusionProjectId: model.projectId } },
  };
  const createTasks = trpc.projectPlan.createTasks.useMutation(mutationOptions);
  const confirmTask =
    trpc.requirement.confirmAndCreateTask.useMutation(mutationOptions);
  const pendingCreate = useRef<
    { kind: "create"; input: Parameters<typeof createTasks.mutateAsync>[0] } |
    { kind: "confirm"; input: Parameters<typeof confirmTask.mutateAsync>[0] } | null
  >(null);
  const [hasPendingCreate, setHasPendingCreate] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmationNote, setConfirmationNote] = useState("");

  // Keep the exact request on an ambiguous failure. A replay may find the
  // task already mounted after refresh, or renamed/deleted by another member.
  async function addTask() {
    const focusAtSubmit = document.activeElement;
    let createdId: number | undefined;
    const phaseId = model.phases.find(p => p.title === stage)?.id;
    const task = { title: "新任务", priority: "medium" as const };
    if (!pendingCreate.current && req.status === "proposed" && !confirming) {
      setConfirming(true);
      return;
    }
    if (
      !pendingCreate.current &&
      req.status === "proposed" &&
      !confirmationNote.trim() &&
      !req.sourceCount
    ) {
      notify.error("请填写需求确认说明");
      return;
    }
    if (
      await model.run(async () => {
        try {
          pendingCreate.current ??=
            req.status === "proposed"
              ? {
                  kind: "confirm",
                  input: {
                    requirementId: req.id,
                    expectedVersion: req.version,
                    expectedProjectVersion: model.projectVersion,
                    confirmationNote: confirmationNote.trim() || null,
                    task: { ...task, phaseId },
                    operationId: createBusinessId(),
                  },
                }
              : {
                  kind: "create",
                  input: {
                    projectId: model.projectId,
                    phaseId,
                    expectedProjectVersion: model.projectVersion,
                    tasks: [{ ...task, requirementIds: [req.id] }],
                    operationId: createBusinessId(),
                  },
                };
          setHasPendingCreate(true);
          const pending = pendingCreate.current;
          if (pending.kind === "confirm")
            await confirmTask.mutateAsync(pending.input);
          else {
            const [created] = await createTasks.mutateAsync(pending.input);
            if (!created) throw new Error("未收到任务回执，请重试原操作");
            if (!created.deletedAt && created.title === task.title) createdId = created.id;
          }
          pendingCreate.current = null;
        } catch (e) {
          if (
            ["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"].includes(
              (e as { data?: { code?: string } }).data?.code ?? ""
            )
          )
            pendingCreate.current = null;
          throw e;
        } finally {
          setHasPendingCreate(pendingCreate.current !== null);
        }
      }, "已新增任务")
    ) {
      // A user who has already moved to another editor keeps their focus.
      if (document.activeElement === focusAtSubmit || document.activeElement === document.body)
        setNewTaskId(createdId);
      setConfirming(false);
      setConfirmationNote("");
    }
  }

  return {
    addTask, confirming, setConfirming, confirmationNote, setConfirmationNote,
    hasPendingCreate, newTaskId, clearNewTask: () => setNewTaskId(undefined),
  };
}
