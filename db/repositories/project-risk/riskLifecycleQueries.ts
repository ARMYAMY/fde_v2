import { OPEN_RISK_STATUSES } from "../../../domain/project/riskStatus";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { projectRisks } from "../../schema";
import type { AppTransaction } from "../../../api/queries/connection";

export function readSummaryRisks(tx: AppTransaction, projectId: number) {
  return tx.select().from(projectRisks)
    .where(and(eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt),
      inArray(projectRisks.status, [...OPEN_RISK_STATUSES]))).all();
}
