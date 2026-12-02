/** Add architecture collections without changing project or source-document data. */
import Database from "better-sqlite3";
import path from "node:path";
const db = new Database(
  process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db"),
  { fileMustExist: true }
);
try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    if (!(db.pragma("table_info(projects)") as unknown[]).length)
      throw Error("Run project foundation migrations first");
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_architecture_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
        key TEXT NOT NULL, draft_id TEXT NOT NULL, name TEXT NOT NULL, mime_type TEXT NOT NULL,
        size INTEGER NOT NULL, sha256 TEXT NOT NULL, storage_key TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'staged', uploaded_by INTEGER NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, cleared_at INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_project_architecture_file_key ON project_architecture_files(project_id,key);
      CREATE TABLE IF NOT EXISTS project_architecture_collections (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id), version INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS project_architecture_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
        draft_id TEXT NOT NULL, actor_id INTEGER NOT NULL REFERENCES users(id), cancelled INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_project_architecture_draft ON project_architecture_drafts(project_id,draft_id);
      CREATE TABLE IF NOT EXISTS project_architecture_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
        version INTEGER NOT NULL, operation_id TEXT NOT NULL, request_hash TEXT NOT NULL, snapshot TEXT NOT NULL,
        created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_project_architecture_revision ON project_architecture_revisions(project_id,version);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_project_architecture_operation ON project_architecture_revisions(project_id,operation_id);
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
    `);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(
      "20261202_project_architecture_v1"
    );
    if (
      db.pragma("quick_check", { simple: true }) !== "ok" ||
      (db.pragma("foreign_key_check") as unknown[]).length
    )
      throw Error("Architecture migration integrity check failed");
  })();
  console.log("project architecture migration complete");
} finally {
  db.close();
}
