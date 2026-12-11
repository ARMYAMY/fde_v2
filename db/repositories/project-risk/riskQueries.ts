import { and, desc, eq, isNull } from "drizzle-orm";
import { projectRisks } from "../../schema";
import { getDb } from "../../../api/queries/connection";
import { riskCounts } from "../../../domain/project/riskStatus";

// The single effective risk set used by the list and project overview statistics.
export function listProjectRisks(projectId: number) {
  return getDb().select().from(projectRisks)
    .where(and(eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt))).orderBy(desc(projectRisks.id)).all();
}
export function countProjectRisks(projectId: number) {
  return riskCounts(listProjectRisks(projectId));
}
