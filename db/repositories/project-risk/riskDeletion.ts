import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { projectEvents, projectRisks, projectRiskCollaborators } from "../../schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import { createRiskAccessReader } from "./riskAccessRepository";
import { retireRiskImages } from "../project/riskImagesRepository";
import { projectRiskImages } from "../../project-risk-images-schema";

function operations(tx: AppTransaction) {
  return {
    access: createRiskAccessReader(tx),
    findReceipt: (key: string) => tx.select().from(projectEvents)
      .where(eq(projectEvents.uniqueKey, key)).get(),
    collaborators: (riskId: number) => tx.select({ userId: projectRiskCollaborators.userId })
      .from(projectRiskCollaborators).where(eq(projectRiskCollaborators.riskId, riskId)).all(),
    images: (riskId: number) => tx.select().from(projectRiskImages)
      .where(eq(projectRiskImages.riskId, riskId)).all(),
    markDeleted: (riskId: number, version: number, actorId: number) => tx.update(projectRisks)
      .set({ deletedAt: new Date(), deletedBy: actorId, updatedAt: new Date(), version: sql`${projectRisks.version} + 1` })
      .where(and(eq(projectRisks.id, riskId), eq(projectRisks.version, version), isNull(projectRisks.deletedAt)))
      .returning().get(),
    retireImages: (riskId: number) => retireRiskImages(tx, riskId),
    recordChange: (input: Parameters<typeof writeMemoryChange>[1]) => writeMemoryChange(tx, input),
  };
}
export function riskDeletionTransaction<T>(work: (store: ReturnType<typeof operations>) => T): T {
  return getDb().transaction(tx => work(operations(tx)), { behavior: "immediate" });
}

/** Only used after the caller authorizes this project's history. */
export function readDeletedRiskIds(projectId: number, ids: number[]) {
  if (!ids.length) return new Set<number>();
  return new Set(getDb().select({ id: projectRisks.id }).from(projectRisks)
    .where(and(eq(projectRisks.projectId, projectId), inArray(projectRisks.id, ids), isNotNull(projectRisks.deletedAt)))
    .all().map(row => row.id));
}
