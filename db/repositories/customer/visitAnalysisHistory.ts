import { and, desc, eq, ne } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { VisitAnalysisSnapshot } from "@contracts/visitAnalysisHistory";
import { getDb, getSqliteClient, type AppTransaction } from "../../../api/queries/connection";
import { customers, visitSummaries } from "../../schema";

const visitAnalysisHistory = sqliteTable("customer_visit_analysis_history", {
  summaryId: integer("summary_id").primaryKey()
    .references(() => visitSummaries.id, { onDelete: "cascade" }),
  materialVersion: integer("material_version").notNull(),
  snapshot: text("snapshot_json", { mode: "json" }).notNull().$type<VisitAnalysisSnapshot>(),
});

export function hasVisitAnalysisHistoryTable() {
  return Boolean(getSqliteClient().prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'customer_visit_analysis_history'"
  ).get());
}

export function insertVisitAnalysisSnapshot(
  tx: AppTransaction,
  row: typeof visitAnalysisHistory.$inferInsert,
) {
  tx.insert(visitAnalysisHistory).values(row).run();
}

const historyFields = {
  summaryId: visitAnalysisHistory.summaryId,
  analysisVersion: visitSummaries.version,
  materialVersion: visitAnalysisHistory.materialVersion,
  createdAt: visitSummaries.createdAt,
};

function forVisit(visitId: number) {
  return and(eq(visitSummaries.customerId, visitId), ne(customers.source, "deleted"));
}

export function listVisitAnalysisSnapshots(visitId: number) {
  if (!hasVisitAnalysisHistoryTable()) return [];
  return getDb().select(historyFields)
    .from(visitAnalysisHistory)
    .innerJoin(visitSummaries, eq(visitSummaries.id, visitAnalysisHistory.summaryId))
    .innerJoin(customers, eq(customers.id, visitSummaries.customerId))
    .where(forVisit(visitId))
    .orderBy(desc(visitSummaries.version), desc(visitSummaries.id))
    .all();
}

export function readVisitAnalysisSnapshot(visitId: number, summaryId: number) {
  if (!hasVisitAnalysisHistoryTable()) return null;
  return readSnapshot(getDb(), visitId, summaryId);
}

export function readVisitAnalysisSnapshotIn(tx: AppTransaction, visitId: number, summaryId: number) {
  return readSnapshot(tx, visitId, summaryId);
}

function readSnapshot(reader: Pick<AppTransaction, "select">, visitId: number, summaryId: number) {
  return reader.select({
    ...historyFields,
    visitId: customers.id,
    customerGroupId: customers.customerGroupId,
    snapshot: visitAnalysisHistory.snapshot,
  })
    .from(visitAnalysisHistory)
    .innerJoin(visitSummaries, eq(visitSummaries.id, visitAnalysisHistory.summaryId))
    .innerJoin(customers, eq(customers.id, visitSummaries.customerId))
    .where(and(eq(visitAnalysisHistory.summaryId, summaryId), forVisit(visitId)))
    .get() ?? null;
}
