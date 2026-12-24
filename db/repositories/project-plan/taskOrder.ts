import { and, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import { projectEvents as events, projectPlanItems as tasks, projectTaskRequirementLinks as links,
  requirements } from "../../schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";

const action = "project_plan.tasks_reordered";

// One membership read and one latest-snapshot read for the entire plan, not one per card.
function read(tx: AppTransaction, projectId: number, requirementId?: number) {
  const rows = tx.select({
    requirementId: links.requirementId, linkId: links.id, taskId: tasks.id,
    single: sql<number>`(select count(*) from project_task_requirement_links l where l.task_id = ${tasks.id}) = 1`.mapWith(Boolean),
  }).from(links)
    .innerJoin(tasks, eq(tasks.id, links.taskId))
    .innerJoin(requirements, eq(requirements.id, links.requirementId))
    .where(and(eq(links.projectId, projectId), eq(tasks.projectId, projectId),
      eq(requirements.projectId, projectId), isNull(requirements.deletedAt), ne(requirements.status, "rejected"),
      eq(tasks.itemType, "task"), isNull(tasks.deletedAt),
      requirementId === undefined ? undefined : eq(links.requirementId, requirementId)))
    .orderBy(tasks.id).all();
  const latest = tx.select({ id: max(events.id) }).from(events)
    .where(and(eq(events.projectId, projectId), eq(events.eventType, "project_state"),
      eq(events.actionType, action), eq(events.targetType, "requirement"),
      requirementId === undefined ? undefined : eq(events.targetId, requirementId)))
    .groupBy(events.targetId);
  const snapshots = tx.select({ id: events.id, target: events.targetId, data: events.metadataJson })
    .from(events).where(inArray(events.id, latest)).all();
  return { rows, snapshots };
}

export function readTaskOrders(projectId: number) {
  return getDb().transaction(tx => read(tx, projectId));
}

function operations(tx: AppTransaction) {
  return {
    access: createRiskAccessReader(tx),
    read: (projectId: number, requirementId: number) => read(tx, projectId, requirementId),
    receipt: (key: string) => tx.select({ id: events.id, data: events.metadataJson }).from(events)
      .where(eq(events.uniqueKey, key)).get(),
    record: (input: Omit<Parameters<typeof writeMemoryChange>[1], "action">) =>
      writeMemoryChange(tx, { ...input, action }),
  };
}

export function writeTaskOrder<T>(work: (store: ReturnType<typeof operations>) => T) {
  return getDb().transaction(tx => work(operations(tx)), { behavior: "immediate" });
}
