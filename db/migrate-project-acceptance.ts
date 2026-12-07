/** Add completion criteria without importing or replacing browser drafts. */
import Database from "better-sqlite3";
import path from "node:path";

const db = new Database(process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db"), { fileMustExist: true });
try {
  db.transaction(() => {
    const columns = db.pragma("table_info(projects)") as { name: string }[];
    if (!columns.length) throw Error("Run the project foundation migrations first");
    if (!columns.some(column => column.name === "acceptance")) {
      db.exec("ALTER TABLE projects ADD COLUMN acceptance TEXT");
    }
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run("20261201_project_acceptance_v1");
    if (db.pragma("quick_check", { simple: true }) !== "ok") throw Error("Database integrity check failed");
    if ((db.pragma("foreign_key_check") as unknown[]).length) throw Error("Database foreign key check failed");
  })();
  console.log("project acceptance migration complete");
} finally {
  db.close();
}
