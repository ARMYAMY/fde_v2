import { and, eq, isNull, sql } from "drizzle-orm";
import { projectEvents, projectRisks } from "../../schema";
import type { RiskEditFields } from "../../../contracts/riskEditing";
import type { AppTransaction } from "../../../api/queries/connection";
import {
  database,
  writeMemoryChange,
} from "../../../api/services/projectMemoryAccess";
import { countProjectRisks } from "./riskQueries";
import { createRiskPeopleOperations, prepareRiskPeople, prepareRiskOwnerChange } from "./riskPeople";

export function createRiskEditingStore(tx: AppTransaction) {
  const { access, eligible, collaboratorIds, replaceCollaborators } = createRiskPeopleOperations(tx);
  return {
    access,
    people: { eligible, collaboratorIds, replaceCollaborators },
    counts: (projectId: number) => countProjectRisks(projectId, tx),
    validateOwner: (projectId: number, ownerUserId: number | null) =>
      prepareRiskPeople(tx, projectId, ownerUserId, []),
    changeOwner: (projectId: number, riskId: number, ownerUserId: number | null, actorId: number) =>
      prepareRiskOwnerChange(tx, projectId, riskId, ownerUserId, actorId),
    findReceipt: (uniqueKey: string) =>
      tx
        .select()
        .from(projectEvents)
        .where(eq(projectEvents.uniqueKey, uniqueKey))
        .get(),
    listCodes: (projectId: number) =>
      tx
        .select({ code: projectRisks.code })
        .from(projectRisks)
        .where(eq(projectRisks.projectId, projectId))
        .all(),
    insert: (row: typeof projectRisks.$inferInsert) =>
      tx.insert(projectRisks).values(row).returning().get(),
    update: (riskId: number, expectedVersion: number, patch: RiskEditFields & { status?: "open" | "mitigating" | "closed" }) =>
      tx
        .update(projectRisks)
        .set({
          ...patch,
          version: sql`${projectRisks.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(projectRisks.id, riskId),
            eq(projectRisks.version, expectedVersion),
            isNull(projectRisks.deletedAt)
          )
        )
        .returning()
        .get(),
    recordChange: (input: Parameters<typeof writeMemoryChange>[1]) =>
      writeMemoryChange(tx, input),
  };
}

export type RiskEditingStore = ReturnType<typeof createRiskEditingStore>;

// Never expose the raw transaction to the application. Receipt, CAS and memory
// writes must either commit together or all roll back, including audit/outbox.
export function riskEditingTransaction<T>(
  run: (store: RiskEditingStore) => T
): T {
  return database().transaction(tx => run(createRiskEditingStore(tx)), {
    behavior: "immediate",
  });
}
