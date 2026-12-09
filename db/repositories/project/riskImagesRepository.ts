import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectRiskImages as images, projectRiskImageFiles as files } from "../../project-risk-images-schema";
import type { RiskImageInput, RiskImageScope } from "../../../contracts/projectRiskImages";

export type RiskImageRow = typeof images.$inferSelect;
export const riskImageTransaction = <T>(fn: (tx: AppTransaction) => T) =>
  getDb().transaction(fn, { behavior: "immediate" });
export function findRiskImage(tx: AppTransaction, input: RiskImageInput) {
  return tx.select().from(images).where(and(eq(images.projectId, input.projectId),
    eq(images.riskId, input.riskId), eq(images.key, input.key))).get();
}
export function listRiskImageRows(tx: AppTransaction, scope: RiskImageScope) {
  return tx.select().from(images).where(and(eq(images.projectId, scope.projectId),
    eq(images.riskId, scope.riskId))).all();
}
export function riskImageUsage(tx: AppTransaction, projectId: number) {
  return tx.select({ bytes: sql<number>`coalesce(sum(${images.size}),0)` }).from(images)
    .where(and(eq(images.projectId, projectId), isNull(images.clearedAt))).get()!.bytes;
}
export function insertRiskImage(tx: AppTransaction, row: typeof images.$inferInsert) {
  return tx.insert(images).values(row).returning().get();
}
export function updateRiskImage(tx: AppTransaction, id: number, changes: Partial<typeof images.$inferInsert>) {
  return tx.update(images).set(changes).where(eq(images.id, id)).returning().get();
}
export function trackRiskImageFile(tx: AppTransaction, row: RiskImageRow) {
  tx.insert(files).values({ storageKey: row.storageKey, imageId: row.id }).run();
}
export function riskImageFileIntents(tx: AppTransaction, imageId: number) {
  return tx.select().from(files).where(eq(files.imageId, imageId)).all();
}
export function markRiskImageFile(tx: AppTransaction, storageKey: string, clearedAt: number | null) {
  tx.update(files).set({ clearedAt }).where(eq(files.storageKey, storageKey)).run();
}
/** #257 calls inside its risk deletion transaction: immediately deny every image, retain cleanup records. */
export function retireRiskImages(tx: AppTransaction, riskId: number) {
  tx.update(images).set({ state: "deleted" }).where(and(eq(images.riskId, riskId), ne(images.state, "deleted"))).run();
}
