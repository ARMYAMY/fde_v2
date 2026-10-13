/** Workspace AI project assistant: additive project profile, progress and review metadata. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH =
  process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261013_project_ai_assistant_v1";
const db = new Database(DB_PATH);

function columns(table: string) {
  return new Set(
    (
      db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    ).map(row => row.name)
  );
}

function addColumn(table: string, name: string, definition: string) {
  if (!columns(table).has(name))
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}

const migrate = db.transaction(() => {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL DEFAULT (unixepoch())
  )`);

  addColumn("projects", "background", "TEXT");
  addColumn("projects", "scope", "TEXT");
  addColumn("projects", "current_situation", "TEXT");
  addColumn(
    "project_ai_runs",
    "base_memory_revision",
    "INTEGER NOT NULL DEFAULT 0"
  );
  addColumn(
    "project_ai_candidates",
    "operation_type",
    "TEXT NOT NULL DEFAULT 'create'"
  );
  addColumn("project_ai_candidates", "target_entity_type", "TEXT");
  addColumn("project_ai_candidates", "target_entity_id", "INTEGER");
  addColumn(
    "project_ai_candidates",
    "base_memory_revision",
    "INTEGER NOT NULL DEFAULT 0"
  );
  addColumn("project_ai_candidates", "candidate_key", "TEXT");
  addColumn("project_ai_candidates", "dependency_keys_json", "TEXT");

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_project_ai_candidates_target
      ON project_ai_candidates(project_id,target_entity_type,target_entity_id,status,id);
    CREATE INDEX IF NOT EXISTS idx_project_ai_candidates_run
      ON project_ai_candidates(ai_run_id,status,id);
    CREATE TABLE IF NOT EXISTS project_progress_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      completed_items TEXT,
      in_progress_items TEXT,
      blockers TEXT,
      next_steps TEXT,
      occurred_at INTEGER NOT NULL,
      source_document_id INTEGER,
      origin TEXT NOT NULL DEFAULT 'manual',
      version INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(project_id) REFERENCES projects(id),
      FOREIGN KEY(source_document_id) REFERENCES source_documents(id),
      FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_progress_project_time
      ON project_progress_updates(project_id,occurred_at,id);
    CREATE INDEX IF NOT EXISTS idx_project_progress_source
      ON project_progress_updates(source_document_id,id);
    INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
  `);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok")
    throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length)
    throw new Error(
      `foreign_key_check found ${foreignKeyErrors.length} error(s)`
    );
  console.log(
    JSON.stringify({
      migrationId: MIGRATION_ID,
      quickCheck: "ok",
      foreignKeyErrors: 0,
    })
  );
} finally {
  db.close();
}
