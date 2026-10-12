/** Workspace timeline digest: additive event metadata only. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261012_workspace_timeline_digest_v1";
const db = new Database(DB_PATH);

function hasColumn(table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(
    item => item.name === column,
  );
}

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);
  const additions = [
    ["action_type", "TEXT"],
    ["importance", "TEXT"],
    ["batch_key", "TEXT"],
    ["metadata_json", "TEXT"],
  ] as const;
  for (const [column, definition] of additions) {
    if (!hasColumn("project_events", column)) {
      db.exec(`ALTER TABLE project_events ADD COLUMN ${column} ${definition}`);
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_project_events_batch
      ON project_events(project_id,batch_key);
    INSERT OR IGNORE INTO schema_migrations (id) VALUES ('${MIGRATION_ID}');
  `);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length) throw new Error(`foreign_key_check found ${foreignKeyErrors.length} error(s)`);
  const eventCount = (db.prepare("SELECT count(*) AS count FROM project_events").get() as { count: number }).count;
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", foreignKeyErrors: 0, eventCount }));
} finally {
  db.close();
}
