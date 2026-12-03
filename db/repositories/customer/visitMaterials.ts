import { eq, and } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { getDb, getSqliteClient, type AppTransaction } from "../../../api/queries/connection";
import { customers } from "../../schema";

const visitMaterials = sqliteTable("customer_visit_materials", {
  visitId: integer("visit_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  content: text("content").notNull(),
  fileName: text("file_name"),
  participants: text("participants"),
  requestHash: text("request_hash").notNull(),
}, table => [primaryKey({ columns: [table.visitId, table.version] })]);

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
}

export function findInitialVisitMaterials(tx: AppTransaction, visitId: number) {
  return tx.select({ requestHash: visitMaterials.requestHash })
    .from(visitMaterials)
    .where(and(eq(visitMaterials.visitId, visitId), eq(visitMaterials.version, 1)))
    .get();
}

export function listVisitMaterials(visitId: number) {
  if (!visitMaterialsTableExists()) return [];
  return getDb().select({ version: visitMaterials.version, fileName: visitMaterials.fileName })
    .from(visitMaterials).where(eq(visitMaterials.visitId, visitId)).orderBy(visitMaterials.version).all();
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
