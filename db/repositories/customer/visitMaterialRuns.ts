import { and, eq, sql } from "drizzle-orm";
import { integer, primaryKey, sqliteTable } from "drizzle-orm/sqlite-core";
import { analysisTasks } from "../../schema";
import { getDb, getSqliteClient, type AppDatabase, type AppTransaction } from "../../../api/queries/connection";

const visitMaterialRuns = sqliteTable("customer_visit_material_runs", {
  visitId: integer("visit_id").notNull(),
  version: integer("material_version").notNull(),
  taskId: integer("task_id").notNull().unique().references(() => analysisTasks.id, { onDelete: "cascade" }),
}, table => [primaryKey({ columns: [table.visitId, table.version] })]);

type Reader = Pick<AppDatabase, "select">;

function hasRunTable() {
  return Boolean(getSqliteClient().prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'customer_visit_material_runs'"
  ).get());
}

export function ensureVisitMaterialRunsTable() {
  if (hasRunTable()) return true;
  const sqlite = getSqliteClient();
  if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fde_bootstrap_state'").get()) {
    return false;
  }
  sqlite.exec(`CREATE TABLE IF NOT EXISTS customer_visit_material_runs (
    visit_id INTEGER NOT NULL,
    material_version INTEGER NOT NULL,
    task_id INTEGER NOT NULL UNIQUE REFERENCES analysis_tasks(id) ON DELETE CASCADE,
    PRIMARY KEY (visit_id, material_version),
    FOREIGN KEY (visit_id, material_version) REFERENCES customer_visit_materials(visit_id, version) ON DELETE CASCADE
  )`);
  return true;
}

function selectRuns(reader: Reader) {
  return reader.select({
    version: visitMaterialRuns.version,
    taskId: analysisTasks.id,
    status: analysisTasks.status,
    progress: analysisTasks.progress,
    resultId: analysisTasks.resultId,
  }).from(visitMaterialRuns).innerJoin(analysisTasks, eq(analysisTasks.id, visitMaterialRuns.taskId));
}

export function listVisitMaterialRuns(visitId: number) {
  if (!hasRunTable()) return [];
  return selectRuns(getDb()).where(eq(visitMaterialRuns.visitId, visitId)).all();
}

export function getVisitMaterialRunForTask(taskId: number) {
  if (!hasRunTable()) return undefined;
  return getDb().select({ visitId: visitMaterialRuns.visitId, version: visitMaterialRuns.version })
    .from(visitMaterialRuns).where(eq(visitMaterialRuns.taskId, taskId)).get();
}

export function startVisitMaterialRun(
  { visitId, version, customerGroupId }: { visitId: number; version: number; customerGroupId: number },
  actorId: number,
  authorize: (tx: AppTransaction) => void,
) {
  return getDb().transaction(tx => {
    authorize(tx);
    const run = selectRuns(tx).where(and(eq(visitMaterialRuns.visitId, visitId), eq(visitMaterialRuns.version, version))).get();
    if (run) {
      if (run.status === "failed") {
        tx.update(analysisTasks).set({
          status: "pending",
          step: "manual_retry",
          progress: 0,
          retryCount: 0,
          errorMsg: null,
          resultId: null,
          createdBy: actorId,
          completedAt: null,
          version: sql`${analysisTasks.version} + 1`,
          updatedAt: new Date(),
        }).where(eq(analysisTasks.id, run.taskId)).run();
      }
      return { taskId: run.taskId, done: run.status === "done", enqueue: run.status === "failed" || run.status === "pending" };
    }

    const task = tx.insert(analysisTasks).values({
      type: "visit_analysis",
      customerId: visitId,
      customerGroupId,
      createdBy: actorId,
      status: "pending",
    }).returning({ id: analysisTasks.id }).get();
    tx.insert(visitMaterialRuns).values({ visitId, version, taskId: task.id }).run();
    return { taskId: task.id, done: false, enqueue: true };
  }, { behavior: "immediate" });
}
