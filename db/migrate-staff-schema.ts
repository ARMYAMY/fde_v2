/** 手动执行人员库结构自愈迁移：DATABASE_PATH=/path/to/fde_training.db npx tsx db/migrate-staff-schema.ts */
import Database from "better-sqlite3";
import path from "node:path";
import { migrateStaffSchema, STAFF_SCHEMA_MIGRATION } from "../api/services/staffSchema";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);

try {
  migrateStaffSchema(db);
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  console.log(`[migrate-staff-schema] applied ${STAFF_SCHEMA_MIGRATION} on ${DB_PATH}; quick_check=ok`);
} finally {
  db.close();
}
