/** Add the project blocked flag and the seven project stages without altering existing records. */
import Database from "better-sqlite3";
import path from "node:path";

const databasePath =
  process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const migrationId = "20261201_project_catalog_v1";
const db = new Database(databasePath, { fileMustExist: true });

try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    const columns = db.pragma("table_info(projects)") as { name: string }[];
    if (!columns.length) throw new Error("projects table is missing");
    if (!columns.some(column => column.name === "is_blocked")) {
      db.exec(
        "ALTER TABLE projects ADD COLUMN is_blocked INTEGER NOT NULL DEFAULT 0 CHECK (is_blocked IN (0, 1))"
      );
    }

    const insertStage = db.prepare(`
      INSERT INTO stages (name, "order", color, is_default, stage_type)
      SELECT ?, ?, ?, 0, 'project'
      WHERE NOT EXISTS (
        SELECT 1 FROM stages WHERE stage_type = 'project' AND name = ?
      )
    `);
    const names = [
      "产品定位",
      "需求分析",
      "原型设计",
      "程序开发",
      "软件测试",
      "部署上线",
      "持续迭代",
    ];
    names.forEach((name, index) =>
      insertStage.run(name, index + 1, "#64748b", name)
    );
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(
      migrationId
    );
  })();
  if (db.pragma("quick_check", { simple: true }) !== "ok") {
    throw new Error("Database integrity check failed");
  }
  console.log(`Applied ${migrationId}`);
} finally {
  db.close();
}
