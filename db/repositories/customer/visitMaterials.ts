import { eq, and, asc, sql } from "drizzle-orm";
import type { AppendVisitMaterialsInput } from "@contracts/visitMaterialOrganization";
import { getDb, getSqliteClient, type AppTransaction } from "../../../api/queries/connection";
import { visitMaterials } from "./visitMaterialSchema";
import { visitMaterialBatches, visitMaterialVersions } from "./visitMaterialSchema";
import { hasVisitMaterialOrganizationSchema } from "./visitMaterialRuns";
import { customers } from "../../schema";

function visitMaterialsTableExists() {
  return Boolean(getSqliteClient().prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'customer_visit_materials'",
  ).get());
}

// Compatibility name retained; all creation belongs to controlled migrations.
export function ensureVisitMaterialsTable() {
  return visitMaterialsTableExists();
}

export function insertInitialVisitMaterials(tx: AppTransaction, row: Omit<typeof visitMaterials.$inferInsert, "version">) {
  tx.insert(visitMaterials).values({ ...row, version: 1 }).run();
  if (hasVisitMaterialOrganizationSchema()) {
    const visit = tx.select({ slug: customers.slug, userId: customers.userId }).from(customers).where(eq(customers.id, row.visitId)).get()!;
    const batch = tx.insert(visitMaterialBatches).values({
      visitId: row.visitId, submissionId: visit.slug, requestHash: row.requestHash, createdBy: visit.userId,
    }).returning({ id: visitMaterialBatches.id }).get();
    tx.insert(visitMaterialVersions).values({ visitId: row.visitId, version: 1, batchId: batch.id }).run();
  }
}

export function findInitialVisitMaterials(tx: AppTransaction, visitId: number) {
  return tx.select({ requestHash: visitMaterials.requestHash })
    .from(visitMaterials)
    .where(and(eq(visitMaterials.visitId, visitId), eq(visitMaterials.version, 1)))
    .get();
}

export function readVisitMaterials(visitId: number, version: number) {
  if (!visitMaterialsTableExists()) return null;
  return getDb().select({
    version: visitMaterials.version,
    content: visitMaterials.content,
    fileName: visitMaterials.fileName,
    participants: visitMaterials.participants,
  }).from(visitMaterials)
    .where(and(eq(visitMaterials.visitId, visitId), eq(visitMaterials.version, version)))
    .get() ?? null;
}

export function findVisitMaterialSubmission(tx: AppTransaction, visitId: number, submissionId: string) {
  const batch = tx.select({ batchId: visitMaterialBatches.id, requestHash: visitMaterialBatches.requestHash })
    .from(visitMaterialBatches).where(and(eq(visitMaterialBatches.visitId, visitId), eq(visitMaterialBatches.submissionId, submissionId))).get();
  if (!batch) return undefined;
  const material = tx.select({ version: visitMaterialVersions.version }).from(visitMaterialVersions)
    .innerJoin(visitMaterials, and(eq(visitMaterials.visitId, visitMaterialVersions.visitId), eq(visitMaterials.version, visitMaterialVersions.version)))
    .where(and(eq(visitMaterialVersions.visitId, visitId), eq(visitMaterialVersions.batchId, batch.batchId), eq(visitMaterials.requestHash, batch.requestHash)))
    .orderBy(asc(visitMaterialVersions.version)).get();
  return { ...batch, version: material?.version };
}

/** Caller holds an immediate transaction and has rechecked this visit's access. */
export function insertAppendedVisitMaterials(tx: AppTransaction, input: AppendVisitMaterialsInput, requestHash: string, actorId: number) {
  const version = tx.select({ next: sql<number>`coalesce(max(${visitMaterials.version}), 0) + 1` })
    .from(visitMaterials).where(eq(visitMaterials.visitId, input.visitId)).get()!.next;
  const batch = tx.insert(visitMaterialBatches).values({
    visitId: input.visitId, submissionId: input.submissionId, requestHash, createdBy: actorId,
  }).returning({ id: visitMaterialBatches.id }).get();
  tx.insert(visitMaterials).values({
    visitId: input.visitId, version, content: input.content,
    fileName: input.fileName ?? null, participants: input.participants || null, requestHash,
  }).run();
  tx.insert(visitMaterialVersions).values({ visitId: input.visitId, batchId: batch.id, version }).run();
  return { batchId: batch.id, version };
}
