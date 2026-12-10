import { eq, and } from "drizzle-orm";
import { getDb, getSqliteClient, type AppTransaction } from "../../../api/queries/connection";
import { visitMaterials } from "./visitMaterialSchema";
import { visitMaterialBatches, visitMaterialVersions } from "./visitMaterialSchema";
import { hasVisitMaterialOrganizationSchema } from "./visitMaterialRuns";
import { customers } from "../../schema";

function visitMaterialsTableExists() {
  return Boolean(getSqliteClient().prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'customer_visit_materials'",
  ).get());
}

// 普通存量库按需补齐；保留初始化工具管理的旧清单结构指纹。
export function ensureVisitMaterialsTable() {
  const sqlite = getSqliteClient();
  if (visitMaterialsTableExists()) return true;
  if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fde_bootstrap_state'").get()) {
    return false;
  }
  sqlite.exec(`CREATE TABLE IF NOT EXISTS customer_visit_materials (
    visit_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    file_name TEXT,
    participants TEXT,
    request_hash TEXT NOT NULL,
    PRIMARY KEY (visit_id, version)
  )`);
  return true;
}

export function insertInitialVisitMaterials(tx: AppTransaction, row: Omit<typeof visitMaterials.$inferInsert, "version">) {
  tx.insert(visitMaterials).values({ ...row, version: 1 }).run();
  if (hasVisitMaterialOrganizationSchema()) {
    const visit = tx.select({ slug: customers.slug, userId: customers.userId }).from(customers).where(eq(customers.id, row.visitId)).get()!;
    const batch = tx.insert(visitMaterialBatches).values({
      visitId: row.visitId, submissionId: visit.slug, requestHash: row.requestHash, createdBy: visit.userId,
    }).returning({ id: visitMaterialBatches.id }).get();
    tx.insert(visitMaterialVersions).values({ visitId: row.visitId, version: 1, batchId: batch.id }).run();
  }
}

export function findInitialVisitMaterials(tx: AppTransaction, visitId: number) {
  return tx.select({ requestHash: visitMaterials.requestHash })
    .from(visitMaterials)
    .where(and(eq(visitMaterials.visitId, visitId), eq(visitMaterials.version, 1)))
    .get();
}

export function readVisitMaterials(visitId: number, version: number) {
  if (!visitMaterialsTableExists()) return null;
  return getDb().select({
    version: visitMaterials.version,
    content: visitMaterials.content,
    fileName: visitMaterials.fileName,
    participants: visitMaterials.participants,
  }).from(visitMaterials)
    .where(and(eq(visitMaterials.visitId, visitId), eq(visitMaterials.version, version)))
    .get() ?? null;
}
