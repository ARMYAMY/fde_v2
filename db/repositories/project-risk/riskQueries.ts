import { and, desc, eq, isNull } from "drizzle-orm";
import { projectRisks } from "../../schema";
import { getDb, type AppDatabase, type AppTransaction } from "../../../api/queries/connection";
import { riskCounts } from "../../../domain/project/riskStatus";

// The single effective risk set used by the list and project overview statistics.
function activeRisks(projectId: number) {
  return and(eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt));
}

export function listProjectRisks(projectId: number) {
  return getDb().select().from(projectRisks).where(activeRisks(projectId)).orderBy(desc(projectRisks.id)).all();
}

export function countProjectRisks(projectId: number, db: AppDatabase | AppTransaction = getDb()) {
  const states = db.select({ status: projectRisks.status }).from(projectRisks).where(activeRisks(projectId)).all();
  return riskCounts(states);
}
