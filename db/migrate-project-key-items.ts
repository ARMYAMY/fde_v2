/** Add a project-scoped collection; never import browser drafts. */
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
      throw Error("Run the project foundation migrations first");
    db.exec(`CREATE TABLE IF NOT EXISTS project_key_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      key TEXT NOT NULL, text TEXT NOT NULL, initial_text TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 0, last_operation TEXT NOT NULL,
      created_by INTEGER NOT NULL REFERENCES users(id), updated_by INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_key_items_key ON project_key_items(project_id,key);
    CREATE INDEX IF NOT EXISTS idx_project_key_items_order ON project_key_items(project_id,created_at,id);
    CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(
      "20261201_project_key_items_v1"
    );
    if (db.pragma("quick_check", { simple: true }) !== "ok")
      throw Error("Database integrity check failed");
    if ((db.pragma("foreign_key_check") as unknown[]).length)
      throw Error("Database foreign key check failed");
  })();
  console.log("project key items migration complete");
} finally {
  db.close();
}
