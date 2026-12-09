import { and, eq } from "drizzle-orm";
import { projects, projectRisks, users } from "../../schema";
import type { AppTransaction } from "../../../api/queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import { projectScope } from "../../../api/repositories/accessScope";
import { getCatalogMember } from "../project/catalogRepository";

// Bind to the caller's transaction: authorization and writes see one snapshot.
export function createRiskAccessReader(tx: AppTransaction) {
  return {
    getAccount: (id: number) =>
      tx.select().from(users).where(eq(users.id, id)).get(),
    getReadableProject: (actor: ProjectActor, id: number) =>
      tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, id), projectScope(actor)))
        .get(),
    getMembership: (projectId: number, userId: number) =>
      getCatalogMember(tx, projectId, userId),
    getRisk: (id: number) =>
      tx.select().from(projectRisks).where(eq(projectRisks.id, id)).get(),
  };
}

export type RiskAccessReader = ReturnType<typeof createRiskAccessReader>;
