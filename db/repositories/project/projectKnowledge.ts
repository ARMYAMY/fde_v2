import { TRPCError } from "@trpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AppTransaction } from "../../../api/queries/connection";
import { canEditGroupChild } from "../../../api/services/customerPolicy";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import { assertTaskTitleApproved } from "../../../api/application/project/taskTitles";
import { prepareTaskPeople } from "../../../api/application/project/taskPeople";
import { ProjectCreateSchema } from "../../../contracts/project";
import type { ProjectActor } from "../../../domain/project/access";
import { domainOutbox, projects, projectEvents, projectPlanItemEvents, projectPlanItems } from "../../schema";
import { inspectTaskRequirement } from "../project-plan/taskRequirement";
import { insertTasksIn } from "../../../api/application/project/taskRequirements";
import { createRiskEditingStore } from "../project-risk/riskEditingRepository";
import { requirementOperations } from "./requirements";
import { insertProject, type VerifiedReservation } from "./insertProject";

type Task = typeof projectPlanItems.$inferSelect;
type TaskPatch = Partial<Pick<Task, "title" | "description" | "priority" | "ownerUserId" |
  "plannedStartDate" | "plannedEndDate" | "estimatedDays" | "expectedOutcome" | "dependencyNote" | "notes">>;

function updateTask(tx: AppTransaction, actorId: number, current: Task, patch: TaskPatch, confirmation?: string) {
  if (patch.title !== undefined && patch.title !== current.title)
    assertTaskTitleApproved(tx, current.projectId, patch.title, confirmation, current.id);
  const assigning = patch.ownerUserId !== undefined && patch.ownerUserId !== current.ownerUserId;
  if (assigning) prepareTaskPeople(tx, current.projectId, patch.ownerUserId!, undefined, current.id);
  const now = new Date();
  const row = tx.update(projectPlanItems).set({
    ...patch,
    ...(assigning ? { assignedBy: patch.ownerUserId ? actorId : null, assignedAt: patch.ownerUserId ? now : null } : {}),
    version: sql`${projectPlanItems.version} + 1`, updatedAt: now,
  }).where(and(eq(projectPlanItems.id, current.id), eq(projectPlanItems.projectId, current.projectId),
    eq(projectPlanItems.itemType, "task"), isNull(projectPlanItems.deletedAt),
    eq(projectPlanItems.version, current.version))).returning().get();
  if (!row) throw new TRPCError({ code: "CONFLICT", message: "任务已更新，请重新核对" });
  tx.insert(projectPlanItemEvents).values({
    itemId: current.id, eventType: "updated", createdBy: actorId,
    oldValueJson: { ...current }, newValueJson: { ...row },
  }).run();
  return row;
}

// Bind only to #374's active write transaction. Never open a second connection here.
export function projectKnowledgeStore(tx: AppTransaction) {
  if (typeof tx.rollback !== "function")
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "项目采纳需要联合写事务" });
  const risks = createRiskEditingStore(tx);
  return {
    access: risks.access, risks,
    requirements: requirementOperations(tx),
    canAssociate: (actor: ProjectActor, groupId: number) => canEditGroupChild(actor, groupId, tx),
    hasName: (groupId: number, name: string) => !!tx.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.customerGroupId, groupId), eq(projects.name, name))).get(),
    create: (actor: ProjectActor, customerGroupId: number, name: string, reservation?: VerifiedReservation) =>
      insertProject(tx, actor, ProjectCreateSchema.parse({
        customerGroupId, name, businessType: "project", accessLevel: "restricted", ownerUserId: actor.id,
      }), reservation),
    hasBatch: (batchKey: string) => !!tx.select({ id: projectEvents.id }).from(projectEvents)
      .where(eq(projectEvents.batchKey, batchKey)).get(),
    record(change: Parameters<typeof writeMemoryChange>[1]) {
      // Both legacy event inserts ignore duplicate keys. A collision here must roll back
      // the business change instead of committing an extra revision without its event.
      if (risks.findReceipt(change.uniqueKey) || tx.select({ id: domainOutbox.id }).from(domainOutbox)
        .where(eq(domainOutbox.uniqueKey, "memory:" + change.uniqueKey)).get())
        throw new TRPCError({ code: "CONFLICT", message: "采纳记录已存在，请查询原回执" });
      return writeMemoryChange(tx, change);
    },
    task: (projectId: number, taskId: number) => inspectTaskRequirement(tx, { projectId, taskId }),
    createTasks: (actorId: number, projectId: number, tasks: Parameters<typeof insertTasksIn>[2]["tasks"]) =>
      insertTasksIn(tx, actorId, { projectId, tasks }),
    updateTask: (actorId: number, task: Task, patch: TaskPatch, confirmation?: string) =>
      updateTask(tx, actorId, task, patch, confirmation),
  };
}

export type ProjectKnowledgeStore = ReturnType<typeof projectKnowledgeStore>;
