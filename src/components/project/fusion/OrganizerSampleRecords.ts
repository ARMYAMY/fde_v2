import type { ManualItem, ManualTarget } from "./OrganizerData";
import type { Targets } from "./OrganizerTargets";
import type { PlanningLocal } from "./PlanModel";
import { isBrowserProject } from "./demo/enabled";
import type { RiskExtras } from "./RisksMedia";
import { readProjectLocal } from "./localState";
import type { Presentation } from "./catalog";
import { mutateRisk } from "./demo/riskMutations";
import { mutatePlan } from "./demo/planMutations";
import { readBrowserData } from "./demo/data";

export function isSampleTarget(key: ManualTarget) {
  return [
    "profile",
    "background",
    "objective",
    "scope",
    "requirementRecord",
    "taskRecord",
    "riskRecord",
    "materialRecord",
  ].includes(key);
}
export const hasRecord = (key: ManualTarget) =>
  ["requirementRecord", "taskRecord", "riskRecord"].includes(key);
export function sampleRecordWarning(
  item: ManualItem,
  all: ManualItem[],
  targets: Targets
) {
  if (!targets.sample) return "此项只能用于浏览器演示项目。";
  const rows = targets.choices[item.target];
  if (item.target === "profile" && Array.from(item.content.trim()).length > 80)
    return "项目名称最多填写80字。";
  if (
    item.target === "taskRecord" &&
    (!!item.startDate !== !!item.endDate ||
      (item.startDate && item.endDate && item.startDate > item.endDate))
  )
    return "请填写完整有效的计划日期。";
  if (
    item.target === "taskRecord" &&
    item.taskStatus === "blocked" &&
    !item.blocker?.trim()
  )
    return "请填写任务受阻原因。";
  if (
    hasRecord(item.target) &&
    item.recordMode === "edit" &&
    !rows.some(r => r.id === item.entityId)
  )
    return "请选择有效的修改对象。";
  if (["requirementRecord", "taskRecord"].includes(item.target)) {
    if (
      rows.some(
        r =>
          r.name.trim() === item.content.trim() &&
          (item.recordMode !== "edit" || r.id !== item.entityId)
      ) ||
      all.some(
        r =>
          r.id !== item.id &&
          r.accepted &&
          r.target === item.target &&
          r.content.trim() === item.content.trim()
      )
    )
      return "存在同名需求或任务，请修改内容或取消采用。";
  }
  if (item.target === "taskRecord") {
    if (item.relation?.startsWith("new:")) {
      if (
        !all.some(
          r =>
            r.id === item.relation!.slice(4) &&
            r.target === "requirementRecord" &&
            r.accepted
        )
      )
        return "关联的本批需求尚未有效采用，请改关联其他需求或选择不采用此任务。";
    } else if (
      !targets.choices.requirementRecord.some(
        r => "id:" + r.id === item.relation
      )
    )
      return "任务必须关联一个有效的需求。";
  }
  if (
    item.target === "materialRecord" &&
    !targets.draftUploads.some(f => f.id === item.imageId)
  )
    return "请选择本次上传的资料文件。";
  if (
    all.some(
      r =>
        r.accepted &&
        r.id !== item.id &&
        r.target === item.target &&
        ((!hasRecord(item.target) && item.target !== "materialRecord") ||
          (item.recordMode === "edit" &&
            r.recordMode === "edit" &&
            r.entityId === item.entityId))
    )
  )
    return "同一字段或记录在本批被重复修改。";
  return "";
}
type Changed = { id: number; code: string; title: string };
export function applySampleRecords(
  userId: number,
  projectId: number,
  items: ManualItem[],
  planning: PlanningLocal,
  time: string,
  riskExtras: RiskExtras
) {
  if (!isBrowserProject(projectId)) throw Error("项目数据源无效。");
  const data = structuredClone(readBrowserData(userId));
  const presentation = {
    ...readProjectLocal<Presentation>(userId, projectId, "presentation", {}),
  };
  const all = items.filter(i => i.accepted && (isSampleTarget(i.target) || i.target === "taskCollaborators"));
  const newReq = new Map<string, number>();
  const title = (item: ManualItem) => item.content.trim();
  const reqDuplicate = (name: string, id?: number) =>
    data.requirements.some(
      r =>
        !r.deletedAt && !planning.hiddenRequirements.includes(r.id) &&
        r.id !== id &&
        r.title.trim() === name
    );
  for (const item of all.filter(i => i.target === "requirementRecord")) {
    const existing =
      item.recordMode === "edit" ? Number(item.entityId) : undefined;
    if (reqDuplicate(title(item), existing)) throw Error("需求名称重复。");
    const result = mutatePlan(
      data,
      existing ? "requirement.update" : "requirement.create",
      {
        projectId,
        requirementId: existing,
        title: title(item),
        changeReason: "人工确认整理建议",
      }
    ).result as Changed;
    newReq.set(item.id, result.id);
    if (item.stage)
      planning.stages = { ...planning.stages, [result.id]: item.stage };
  }
  for (const item of all) {
    if (item.target === "taskCollaborators") {
      const tasks = [...data.plan.phases.flatMap(phase => phase.tasks), ...data.plan.unassignedTasks];
      const task = tasks.find(row => row.id === Number(item.entityId));
      if (!task) throw Error("关联的任务已失效。");
      mutatePlan(data, "projectPlan.assignTask", {
        taskId: task.id, ownerUserId: task.ownerUserId, collaboratorIds: item.memberIds ?? [],
      });
    }
    if (item.target === "profile") {
      data.detail.project.name = title(item);
      data.detail.project.status =
        item.projectStatus === "已结项" ? "completed" : "active";
      presentation.blocked = item.projectStatus === "受阻";
      presentation.stage = {
        name: item.stage || "产品定位",
        baseStageId: data.detail.project.stageId,
      };
    }
    if (
      item.target === "background" ||
      item.target === "objective" ||
      item.target === "scope"
    )
      data.detail.project[item.target] = title(item);
    if (item.target === "taskRecord") {
      const rid = item.relation?.startsWith("new:")
        ? newReq.get(item.relation.slice(4))
        : Number(item.relation?.slice(3));
      const req = data.requirements.find(
        r => r.id === rid && !r.deletedAt && !planning.hiddenRequirements.includes(r.id)
      );
      if (!req) throw Error("任务关联的需求已失效。");
      const tasks = [
        ...data.plan.phases.flatMap(p => p.tasks),
        ...data.plan.unassignedTasks,
      ];
      const existing =
        item.recordMode === "edit" ? Number(item.entityId) : undefined;
      if (
        tasks.some(
          t =>
            !t.deletedAt &&
            t.id !== existing &&
            !planning.hiddenTasks.includes(t.id) &&
            t.title.trim() === title(item)
        )
      )
        throw Error("任务名称重复。");
      let taskId = existing;
      if (existing) {
        const task = tasks.find(t => t.id === existing);
        if (!task || task.deletedAt || planning.hiddenTasks.includes(existing))
          throw Error("关联的任务已失效。");
        const oldId = task.requirements[0]?.id;
        mutatePlan(data, "projectPlan.updateItem", {
          projectId,
          itemId: existing,
          title: title(item),
        });
        if (oldId !== rid) {
          const old = data.requirements.find(r => r.id === oldId);
          if (old) old.taskCount = Math.max(0, old.taskCount - 1);
          req.taskCount++;
          task.requirements = [
            {
              taskId: task.id,
              id: req.id,
              title: req.title,
              code: req.code,
              status: req.status,
            },
          ];
        }
      } else {
        const phase = data.plan.phases.find(
          p => p.title === (planning.stages[req.id] || "产品定位")
        );
        const created = mutatePlan(data, "projectPlan.createTasks", {
          projectId,
          tasks: [
            {
              title: title(item),
              phaseId: phase?.id,
              ownerUserId: item.ownerId,
              requirementIds: [req.id],
            },
          ],
        }).result as Changed[];
        taskId = created[0].id;
      }
      if (taskId) {
        if (item.taskStatus)
          mutatePlan(data, "projectPlan.changeTaskStatus", {
            projectId,
            itemId: taskId,
            status: item.taskStatus,
            blockerNote: item.blocker,
          });
        if (
          item.taskNotes !== undefined ||
          item.startDate !== undefined ||
          item.endDate !== undefined
        )
          mutatePlan(data, "projectPlan.updateItem", {
            projectId,
            itemId: taskId,
            notes: item.taskNotes,
            plannedStartDate: item.startDate || null,
            plannedEndDate: item.endDate || null,
          });
        const currentTask = [...data.plan.phases.flatMap(phase => phase.tasks), ...data.plan.unassignedTasks]
          .find(row => row.id === taskId)!;
        mutatePlan(data, "projectPlan.assignTask", {
          taskId,
          ownerUserId: item.ownerId ?? currentTask.ownerUserId,
          collaboratorIds: (item.memberIds ?? []).filter(id => id !== item.ownerId),
        });
      }
    }
    if (item.target === "riskRecord") {
      const existing =
        item.recordMode === "edit"
          ? data.risks.find(r => r.id === Number(item.entityId))
          : undefined;
      if (item.recordMode === "edit" && !existing)
        throw Error("关联的风险已失效。");
      const values = {
        projectId,
        description: title(item),
        likelihood: item.riskLevel ?? existing?.likelihood ?? "medium",
        status: item.riskStatus ?? existing?.status ?? "open",
        impact: existing?.impact || title(item),
        ownerUserId: item.ownerId ?? data.detail.project.ownerUserId,
        mitigation: item.mitigation ?? existing?.mitigation ?? "",
      };
      const changed = mutateRisk(
        data,
        existing ? "projectRisk.update" : "projectRisk.create",
        {
          ...values,
          ...(existing
            ? { riskId: existing.id, expectedVersion: existing.version }
            : { expectedProjectVersion: data.detail.project.version }),
        }
      );
      const rid = existing?.id ?? (changed.result as { id: number }).id;
      if (item.memberIds)
        riskExtras[rid] = {
          ...riskExtras[rid],
          collaborators: item.memberIds.filter(id => id !== values.ownerUserId),
        };
    }
  }
  data.detail.project.version++;
  data.detail.project.memoryRevision++;
  Object.assign(data.detail.project, { updatedAt: time });
  return { browserData: data, planning, riskExtras, presentation };
}
