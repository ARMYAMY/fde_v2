/** Workspace phase 1: legacy record suggestions and project evidence links. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261009_workspace_sources_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS legacy_record_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_group_id INTEGER NOT NULL,
      source_type TEXT NOT NULL
        CHECK (source_type IN ('visit','transcript','visit_summary','visit_brief','action_item','milestone','weekly_progress')),
      source_id INTEGER NOT NULL,
      suggested_project_id INTEGER NOT NULL,
      confidence INTEGER CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 100)),
      suggestion_reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','confirmed','rejected')),
      reviewed_by INTEGER,
      reviewed_at INTEGER,
      review_reason TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (customer_group_id) REFERENCES customer_groups(id),
      FOREIGN KEY (suggested_project_id) REFERENCES projects(id),
      FOREIGN KEY (reviewed_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_assignment_unique
      ON legacy_record_assignments(source_type,source_id,suggested_project_id);
    CREATE INDEX IF NOT EXISTS idx_legacy_assignment_inbox
      ON legacy_record_assignments(customer_group_id,status,id);

    CREATE TABLE IF NOT EXISTS project_source_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      customer_group_id INTEGER NOT NULL,
      source_type TEXT NOT NULL
        CHECK (source_type IN ('visit','transcript','visit_summary','visit_brief')),
      source_id INTEGER NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'project'
        CHECK (visibility IN ('project','members','confidential')),
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (customer_group_id) REFERENCES customer_groups(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_source_unique
      ON project_source_links(project_id,source_type,source_id);
    CREATE INDEX IF NOT EXISTS idx_project_source_lookup
      ON project_source_links(source_type,source_id,project_id);
    CREATE INDEX IF NOT EXISTS idx_project_source_customer
      ON project_source_links(customer_group_id,id);

    INSERT OR IGNORE INTO schema_migrations (id) VALUES ('${MIGRATION_ID}');
  `);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length > 0) {
    throw new Error(`PRAGMA foreign_key_check found ${foreignKeyErrors.length} error(s)`);
  }
  const counts = Object.fromEntries(
    ["legacy_record_assignments", "project_source_links"].map((table) => [
      table,
      (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count,
    ])
  );
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", counts }));
} finally {
  db.close();
}
