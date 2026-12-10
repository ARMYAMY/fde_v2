/** Adapted from Leoooolily's #209 asset fa08230e; no request-time DDL. */
import { and, desc, eq, sql } from "drizzle-orm";
import type { OrganizeVisitMaterialInput, VisitMaterialReference } from "@contracts/visitMaterialOrganization";
import { analysisTasks, customers, groupRoleAssignments } from "../../schema";
import { getDb, getSqliteClient, type AppTransaction } from "../../../api/queries/connection";
import { visitMaterialBatches, visitMaterialRuns, visitMaterials, visitMaterialVersions } from "./visitMaterialSchema";

export function hasVisitMaterialOrganizationSchema() {
  const sqlite = getSqliteClient();
  const columns: Record<string, string[]> = {
    customer_visit_material_batches: ["id", "visit_id", "submission_id", "request_hash", "created_by"],
    customer_visit_material_versions: ["visit_id", "material_version", "batch_id"],
    customer_visit_material_runs: ["task_id", "customer_group_id", "visit_id", "material_version", "batch_id", "request_id", "requested_by"],
  };
  return Object.entries(columns).every(([table, required]) => {
    const actual = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    return required.every(name => actual.some(column => column.name === name));
  });
}

export function withVisitMaterialTransaction<T>(work: (tx: AppTransaction) => T): T {
  return getDb().transaction(work, { behavior: "immediate" });
}

export function readVisitMaterialAccess(tx: AppTransaction, visitId: number) {
  const visit = tx.select({
    id: customers.id, customerGroupId: customers.customerGroupId,
    creatorUserId: customers.userId, source: customers.source,
  }).from(customers).where(eq(customers.id, visitId)).get();
  const assignments = visit?.customerGroupId == null ? [] : tx.select({
    userId: groupRoleAssignments.userId, role: groupRoleAssignments.role,
  }).from(groupRoleAssignments).where(eq(groupRoleAssignments.customerGroupId, visit.customerGroupId)).all();
  return { visit, assignments };
}

const sameMaterial = (ref: VisitMaterialReference) => and(
  eq(visitMaterialRuns.customerGroupId, ref.customerGroupId),
  eq(visitMaterialRuns.visitId, ref.visitId),
  eq(visitMaterialRuns.batchId, ref.batchId),
  eq(visitMaterialRuns.version, ref.version),
);
const runFields = {
  taskId: analysisTasks.id, taskVersion: analysisTasks.version,
  status: analysisTasks.status, progress: analysisTasks.progress, resultId: analysisTasks.resultId,
  customerGroupId: visitMaterialRuns.customerGroupId, visitId: visitMaterialRuns.visitId,
  batchId: visitMaterialRuns.batchId, version: visitMaterialRuns.version,
};

export function listVisitMaterialRuns(tx: AppTransaction, visitId: number) {
  return tx.select(runFields).from(visitMaterialRuns)
    .innerJoin(analysisTasks, eq(analysisTasks.id, visitMaterialRuns.taskId))
    .where(eq(visitMaterialRuns.visitId, visitId)).orderBy(desc(analysisTasks.id)).all();
}

export function listRegisteredVisitMaterials(tx: AppTransaction, visitId: number) {
  return tx.select({
    batchId: visitMaterialVersions.batchId, version: visitMaterials.version,
    fileName: visitMaterials.fileName, participants: visitMaterials.participants,
  }).from(visitMaterialVersions)
    .innerJoin(visitMaterials, and(eq(visitMaterials.visitId, visitMaterialVersions.visitId), eq(visitMaterials.version, visitMaterialVersions.version)))
    .innerJoin(visitMaterialBatches, and(eq(visitMaterialBatches.id, visitMaterialVersions.batchId), eq(visitMaterialBatches.visitId, visitMaterialVersions.visitId)))
    .where(eq(visitMaterials.visitId, visitId)).orderBy(desc(visitMaterials.version)).all();
}

export function readRegisteredVisitMaterial(tx: AppTransaction, ref: VisitMaterialReference) {
  return tx.select({
    content: visitMaterials.content, version: visitMaterials.version,
    fileName: visitMaterials.fileName, participants: visitMaterials.participants,
  }).from(visitMaterialVersions)
    .innerJoin(visitMaterials, and(eq(visitMaterials.visitId, visitMaterialVersions.visitId), eq(visitMaterials.version, visitMaterialVersions.version)))
    .innerJoin(visitMaterialBatches, and(eq(visitMaterialBatches.id, visitMaterialVersions.batchId), eq(visitMaterialBatches.visitId, visitMaterialVersions.visitId)))
    .where(and(eq(visitMaterialVersions.visitId, ref.visitId), eq(visitMaterialVersions.batchId, ref.batchId), eq(visitMaterialVersions.version, ref.version)))
    .get();
}

export function getVisitMaterialRunForTask(taskId: number) {
  if (!hasVisitMaterialOrganizationSchema()) return undefined;
  return getDb().select({
    customerGroupId: visitMaterialRuns.customerGroupId, visitId: visitMaterialRuns.visitId,
    version: visitMaterialRuns.version, batchId: visitMaterialRuns.batchId,
  }).from(visitMaterialRuns).where(eq(visitMaterialRuns.taskId, taskId)).get();
}

export function readVisitMaterialTaskAccess(taskId: number) {
  return getDb().select({ customerGroupId: analysisTasks.customerGroupId, visitId: analysisTasks.customerId })
    .from(analysisTasks).where(and(eq(analysisTasks.id, taskId), eq(analysisTasks.type, "visit_analysis"))).get();
}

export function findMaterialRequest(tx: AppTransaction, actorId: number, requestId: string) {
  return tx.select().from(visitMaterialRuns).where(and(
    eq(visitMaterialRuns.requestedBy, actorId), eq(visitMaterialRuns.requestId, requestId),
  )).get();
}

export function latestVisitMaterialRun(tx: AppTransaction, ref: VisitMaterialReference) {
  return tx.select(runFields).from(visitMaterialRuns)
    .innerJoin(analysisTasks, eq(analysisTasks.id, visitMaterialRuns.taskId))
    .where(sameMaterial(ref)).orderBy(desc(analysisTasks.id)).get();
}

export function insertVisitMaterialRun(tx: AppTransaction, ref: OrganizeVisitMaterialInput, actorId: number) {
  const task = tx.insert(analysisTasks).values({
    type: "visit_analysis", customerId: ref.visitId, customerGroupId: ref.customerGroupId,
    createdBy: actorId, status: "pending",
  }).returning({ taskId: analysisTasks.id, taskVersion: analysisTasks.version }).get();
  tx.insert(visitMaterialRuns).values({
    taskId: task.taskId, requestedBy: actorId, requestId: ref.requestId,
    customerGroupId: ref.customerGroupId, visitId: ref.visitId, batchId: ref.batchId, version: ref.version,
  }).run();
  return task;
}

export function retryVisitMaterialRun(tx: AppTransaction, taskId: number, taskVersion: number, actorId: number) {
  return tx.update(analysisTasks).set({
    status: "pending", step: "manual_retry", progress: 0, retryCount: 0,
    errorMsg: null, resultId: null, createdBy: actorId, completedAt: null,
    version: sql`${analysisTasks.version} + 1`, updatedAt: new Date(),
  }).where(and(eq(analysisTasks.id, taskId), eq(analysisTasks.status, "failed"), eq(analysisTasks.version, taskVersion)))
    .returning({ taskId: analysisTasks.id, taskVersion: analysisTasks.version }).get();
}
