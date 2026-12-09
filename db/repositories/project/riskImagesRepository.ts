import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectRiskImages as images, projectRiskImageFiles as files } from "../../project-risk-images-schema";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import { writeAudit } from "../../../api/repositories/projectWriteRepository";
import type { RiskImageInput, RiskImageScope } from "../../../contracts/projectRiskImages";

export type RiskImageRow = typeof images.$inferSelect;
function findRiskImage(tx: AppTransaction, input: RiskImageInput) {
  return tx.select().from(images).where(and(eq(images.projectId, input.projectId),
    eq(images.riskId, input.riskId), eq(images.key, input.key))).get();
}
function listRiskImageRows(tx: AppTransaction, scope: RiskImageScope) {
  return tx.select().from(images).where(and(eq(images.projectId, scope.projectId),
    eq(images.riskId, scope.riskId))).all();
}
function riskImageUsage(tx: AppTransaction, projectId: number) {
  return tx.select({ bytes: sql<number>`coalesce(sum(${images.size}),0)` }).from(images)
    .where(and(eq(images.projectId, projectId), isNull(images.clearedAt))).get()!.bytes;
}
function insertRiskImage(tx: AppTransaction, row: typeof images.$inferInsert) {
  return tx.insert(images).values(row).returning().get();
}
function updateRiskImage(tx: AppTransaction, id: number, changes: Partial<typeof images.$inferInsert>) {
  return tx.update(images).set(changes).where(eq(images.id, id)).returning().get();
}
function trackRiskImageFile(tx: AppTransaction, row: RiskImageRow) {
  tx.insert(files).values({ storageKey: row.storageKey, imageId: row.id }).run();
}
function riskImageFileIntents(tx: AppTransaction, imageId: number) {
  return tx.select().from(files).where(eq(files.imageId, imageId)).all();
}
function markRiskImageFile(tx: AppTransaction, storageKey: string, clearedAt: number | null) {
  tx.update(files).set({ clearedAt }).where(eq(files.storageKey, storageKey)).run();
}
/** #257 calls inside its risk deletion transaction: immediately deny every image, retain cleanup records. */
export function retireRiskImages(tx: AppTransaction, riskId: number) {
  tx.update(images).set({ state: "deleted" }).where(and(eq(images.riskId, riskId), ne(images.state, "deleted"))).run();
}

/** Only persistence holds Drizzle; the application sees the operations needed by this image use case. */
function riskImageOperations(tx: AppTransaction) {
  return {
    access: createRiskAccessReader(tx),
    find: (input: RiskImageInput) => findRiskImage(tx, input),
    list: (scope: RiskImageScope) => listRiskImageRows(tx, scope),
    usage: (projectId: number) => riskImageUsage(tx, projectId),
    insert: (row: typeof images.$inferInsert) => insertRiskImage(tx, row),
    update: (id: number, changes: Partial<typeof images.$inferInsert>) => updateRiskImage(tx, id, changes),
    trackFile: (row: RiskImageRow) => trackRiskImageFile(tx, row),
    fileIntents: (imageId: number) => riskImageFileIntents(tx, imageId),
    markFile: (key: string, clearedAt: number | null) => markRiskImageFile(tx, key, clearedAt),
    retire: (riskId: number) => retireRiskImages(tx, riskId),
    audit: (actorId: number, riskId: number, action: string,
      before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
      writeAudit(tx, actorId, "project_risk", riskId, action, before, after),
  };
}
export type RiskImageStore = ReturnType<typeof riskImageOperations>;
export function riskImageTransaction<T>(work: (store: RiskImageStore) => T): T {
  return getDb().transaction(tx => work(riskImageOperations(tx)), { behavior: "immediate" });
}
