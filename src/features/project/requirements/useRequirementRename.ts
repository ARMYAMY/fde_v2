import { useRef, useState } from "react";
import { useNotify } from "@/components/common/AppNotifications";
import type { Model, Requirement } from "@/components/project/fusion/PlanModel";
import type { RequirementTitles } from "@/components/project/fusion/useRequirementTitles";
import type { trpc } from "@/providers/trpc";
import { needsRequirementReason } from "../../../../domain/project/manualRequirements";

type Update = ReturnType<typeof trpc.requirement.update.useMutation>["mutateAsync"];
type Edit = {
  initialTitle: string;
  expectedVersion: number;
  expectedProjectVersion: number;
  draft: string;
  reason: string;
  conflict: boolean;
};

export function useRequirementRename(
  model: Model,
  req: Requirement,
  titles: RequirementTitles | undefined,
  update: Update
) {
  const notify = useNotify();
  const [edit, setEdit] = useState<Edit | null>(null);
  const cancelled = useRef(false);
  const requiresReason = needsRequirementReason(req);
  const canRename = !!titles && model.canWrite && model.memoryWrite &&
    (!requiresReason || model.canManage);

  // A refetch can replace the row while its editor remains mounted. Only opening
  // the editor or explicitly reviewing a conflict may adopt newer versions.
  function startEdit(draft = req.title, reason = "") {
    if (!canRename || model.busy) return;
    cancelled.current = false;
    setEdit({
      initialTitle: req.title,
      expectedVersion: req.version,
      expectedProjectVersion: model.projectVersion,
      draft,
      reason,
      conflict: false,
    });
  }

  function change(fields: Partial<Pick<Edit, "draft" | "reason">>) {
    setEdit(current => current && { ...current, ...fields });
  }

  function cancel() {
    if (model.busy) return;
    cancelled.current = true;
    setEdit(null);
  }

  async function rename() {
    if (!edit || edit.conflict || cancelled.current || model.busy || !canRename || !titles) return;
    const title = edit.draft.trim();
    if (!title) {
      notify.error("需求名称不能为空");
      return;
    }
    if (title === edit.initialTitle.trim()) {
      // The advisory belongs to the name that will be visible after closing.
      if (await model.run(() => titles.checkUnchanged(req.id, req.title.trim()), null))
        setEdit(null);
      return;
    }
    const changeReason = edit.reason.trim();
    if (requiresReason && !changeReason) {
      notify.error("请填写变更原因");
      return;
    }
    const saved = await model.run(() => titles.save(
      title,
      () => update(
        {
          requirementId: req.id,
          expectedVersion: edit.expectedVersion,
          expectedProjectVersion: edit.expectedProjectVersion,
          title,
          changeReason: changeReason || undefined,
        },
        {
          onError(error) {
            if (error.data?.code === "CONFLICT")
              setEdit(current => current && { ...current, conflict: true });
          },
        }
      ),
      req.id
    ));
    if (saved) setEdit(null);
  }

  return { edit, change, startEdit, cancel, rename, requiresReason, canRename };
}
