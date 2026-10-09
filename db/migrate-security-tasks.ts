/** Security baseline B: durable analysis-task ownership and concurrency fields (idempotent). */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261009_security_tasks_v1";
const db = new Database(DB_PATH);

function hasColumn(table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (row) => row.name === column
  );
}

function addColumn(table: string, column: string, definition: string) {
  if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);
  addColumn("analysis_tasks", "created_by", "INTEGER");
  addColumn("analysis_tasks", "version", "INTEGER NOT NULL DEFAULT 0");
  addColumn("analysis_tasks", "updated_at", "INTEGER");
  db.exec(`
    UPDATE analysis_tasks SET updated_at = COALESCE(updated_at, started_at, unixepoch());
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_creator_status
      ON analysis_tasks(created_by, status, started_at);
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_status_updated
      ON analysis_tasks(status, updated_at);
  `);
  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(MIGRATION_ID);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const counts = db
    .prepare("SELECT status, count(*) AS count FROM analysis_tasks GROUP BY status ORDER BY status")
    .all();
  console.log(`[migrate-security-tasks] applied: ${MIGRATION_ID}`);
  console.log(`[migrate-security-tasks] statusCounts=${JSON.stringify(counts)}`);
  console.log("[migrate-security-tasks] quick_check=ok");
} finally {
  db.close();
}
