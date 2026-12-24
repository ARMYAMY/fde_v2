import { TRPCError } from "@trpc/server";
import type { KnowledgeItem, ProjectItemRef } from "@contracts/projectKnowledge";
import type { ProjectKnowledgeStore } from "@db/repositories/project/projectKnowledge";
import { needsRequirementReason } from "../../../domain/project/manualRequirements";
import { validKnowledgeRequirement } from "../../../domain/project/projectKnowledge";
import { nextRiskCode } from "../../../domain/project/riskEditing";
import { riskClosureError } from "../../../domain/project/riskStatus";
import type { ProjectActor } from "../../../domain/project/access";
import { snapshot } from "./requirements";
import { validatedPlanDates } from "./planDates";
import { requireRiskAccess } from "./riskAccess";

type Change = Omit<Parameters<ProjectKnowledgeStore["record"]>[0],
  "project" | "actorId" | "uniqueKey" | "batchKey" | "auditSource">;
export type KnowledgeContext = {
  projectId: number;
  actor: ProjectActor;
  store: ProjectKnowledgeStore;
  record(keys: string[], change: Change): void;
};

function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "项目子项已变化，请重新核对后采纳" });
}
function invalid(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

type RequirementItem = Extract<KnowledgeItem, { kind: "requirement" }>;
function writeRequirement(ctx: KnowledgeContext, item: RequirementItem) {
  const { store, actor, projectId } = ctx;
  const repo = store.requirements;
  const owner = item.value.ownerUserId;
  const checkOwner = () => {
    if (owner != null && (store.access.getAccount(owner)?.status !== "approved" ||
        !store.access.getMembership(projectId, owner))) invalid("请选择有效的项目成员作为需求负责人");
  };
  const confirmed = {
    status: "confirmed", confirmedBy: actor.id, confirmedAt: new Date(),
    confirmationNote: "项目管理者确认知识包候选",
  };
  const save = () => {
    if (item.operation === "create") {
      checkOwner();
      const row = repo.create({
        projectId, ...item.value, priority: item.value.priority ?? "medium",
        ...confirmed, createdBy: actor.id,
      });
      return { row, beforeJson: null };
    }
    const previous = repo.find(item.targetRef.id);
    if (!previous || previous.requirement.projectId !== projectId) conflict();
    const current = previous.requirement;
    if (current.version !== item.expectedVersion || current.status === "rejected") conflict();
    const { changeReason, ...patch } = item.value;
    if (needsRequirementReason({ status: current.status, isManual: previous.isManual }, patch) && !changeReason)
      invalid("修改正式需求请填写变更原因");
    if (owner !== undefined && owner !== current.ownerUserId) checkOwner();
    const row = repo.update(current.id, item.expectedVersion, {
      ...patch, ...(current.status === "proposed" ? confirmed : {}),
    });
    if (!row) conflict();
    const beforeJson = snapshot(current);
    if (current.status !== "proposed") repo.revise({
      requirementId: current.id, revision: row.version, beforeJson, afterJson: snapshot(row),
      changeReason: changeReason ?? "", changedBy: actor.id,
    });
    return { row, beforeJson };
  };
  const { row, beforeJson } = save();
  ctx.record([item.candidateKey], {
    entityType: "requirement", entityId: row.id, eventType: "requirement",
    action: beforeJson ? "requirement.updated" : "requirement.confirmed",
    title: "采纳项目需求 " + row.code, beforeJson, afterJson: snapshot(row),
  });
  return row;
}

type TaskItem = Extract<KnowledgeItem, { kind: "task" }>;
function taskRequirement(ctx: KnowledgeContext, ref: TaskItem["value"]["requirementRef"], ids: Map<string, number>) {
  const id = ref && ("id" in ref ? ref.id : ids.get(ref.candidateKey));
  const row = id ? ctx.store.requirements.find(id)?.requirement : null;
  if (!row || row.projectId !== ctx.projectId || !validKnowledgeRequirement(row.status))
    invalid("每项任务须关联本项目一条已确认或进行中的有效需求");
  return row.id;
}

function writeTasks(ctx: KnowledgeContext, items: TaskItem[], ids: Map<string, number>, refs: ProjectItemRef[]) {
  const { projectId, store, actor } = ctx;
  const creates = items.filter((item): item is Extract<TaskItem, { operation: "create" }> =>
    item.operation === "create");
  if (creates.length) {
    const tasks = creates.map(({ value }) => {
      const { requirementRef, ...fields } = value;
      return { ...fields, priority: fields.priority ?? "medium",
        requirementIds: [taskRequirement(ctx, requirementRef, ids)] };
    });
    const rows = store.createTasks(actor.id, projectId, tasks);
    rows.forEach(({ id, version }, index) => refs.push({
      id, version, kind: "task", candidateKey: creates[index].candidateKey,
      requirementId: tasks[index].requirementIds[0],
    }));
    ctx.record(creates.map(i => i.candidateKey), {
      entityType: "project_plan_item", entityId: rows[0].id, eventType: "project_state",
      action: "project_plan.tasks_created", title: "采纳项目任务 " + rows.length + " 项",
      afterJson: { ids: rows.map(r => r.id) },
    });
  }
  for (const item of items) {
    if (item.operation !== "update") continue;
    const { task, valid, requirementId } = store.task(projectId, item.targetRef.id);
    if (!valid || !requirementId || task.version !== item.expectedVersion) conflict();
    const { requirementRef, duplicateTitleConfirmation, ...fields } = item.value;
    const parent = taskRequirement(ctx, requirementRef ?? { id: requirementId }, ids);
    if (parent !== requirementId) invalid("不能通过知识包更改任务所属需求");
    if (fields.plannedStartDate !== undefined || fields.plannedEndDate !== undefined)
      Object.assign(fields, validatedPlanDates(fields, task));
    // An accepted candidate still needs a receipt mapping when the task hasn't changed.
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    let row = task;
    if (keys.some(key => fields[key] !== undefined && fields[key] !== task[key])) {
      row = store.updateTask(actor.id, task, fields, duplicateTitleConfirmation);
      ctx.record([item.candidateKey], {
        entityType: "project_plan_item", entityId: row.id, eventType: "project_state",
        action: "project_plan.item_updated", title: "更新项目任务 " + row.code,
        beforeJson: { ...task }, afterJson: { ...row },
      });
    }
    refs.push({ candidateKey: item.candidateKey, kind: "task", id: row.id, version: row.version, requirementId });
  }
}

type RiskItem = Extract<KnowledgeItem, { kind: "risk" }>;
function writeRisk(ctx: KnowledgeContext, item: RiskItem) {
  const { actor, projectId, store } = ctx;
  const risks = store.risks;
  if (item.operation === "create") {
    risks.validateOwner(projectId, item.value.ownerUserId ?? null);
    const row = risks.insert({
      ...item.value, projectId, code: nextRiskCode(risks.listCodes(projectId)), createdBy: actor.id,
    });
    ctx.record([item.candidateKey], {
      entityType: "risk", entityId: row.id, action: "risk.created", eventType: "project_state",
      title: "新增风险 " + row.code, afterJson: { ...row },
    });
    return row;
  }
  const statusChange = "status" in item.value;
  const { risk } = requireRiskAccess(store.access, actor, item.targetRef.id, statusChange ? "manage" : "edit");
  if (risk.projectId !== projectId || risk.version !== item.expectedVersion) conflict();
  const patch = "status" in item.value
    ? { status: item.value.status, mitigation: item.value.note ?? risk.mitigation }
    : item.value;
  const error = riskClosureError("status" in item.value ? item.value.status : risk.status,
    patch.mitigation === undefined ? risk.mitigation : patch.mitigation);
  if (error) invalid(error);
  const people = "ownerUserId" in patch && patch.ownerUserId !== undefined && patch.ownerUserId !== risk.ownerUserId
    ? risks.changeOwner(projectId, risk.id, patch.ownerUserId, actor.id) : null;
  const row = risks.update(risk.id, item.expectedVersion, patch);
  if (!row) conflict();
  ctx.record([item.candidateKey], {
    entityType: "risk", entityId: row.id, eventType: "project_state",
    action: statusChange ? "risk.status_changed" : "risk.updated", title: "更新风险 " + row.code,
    beforeJson: { ...risk, ...people?.before }, afterJson: { ...row, ...people?.after },
  });
  return row;
}

export function applyKnowledgeItems(ctx: KnowledgeContext, items: KnowledgeItem[], refs: ProjectItemRef[]) {
  const ids = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "requirement") continue;
    const { id, version } = writeRequirement(ctx, item);
    ids.set(item.candidateKey, id);
    refs.push({ candidateKey: item.candidateKey, kind: item.kind, id, version });
  }
  writeTasks(ctx, items.filter((item): item is TaskItem => item.kind === "task"), ids, refs);
  for (const item of items) {
    if (item.kind !== "risk") continue;
    const { id, version } = writeRisk(ctx, item);
    refs.push({ candidateKey: item.candidateKey, kind: item.kind, id, version });
  }
}
