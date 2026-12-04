import Database from "better-sqlite3";

const filename = process.env.DATABASE_PATH;
if (!filename) throw Error("Set DATABASE_PATH to the existing project database");
const db = new Database(filename, { fileMustExist: true });
try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    for (const table of ["projects", "users"]) {
      if (!(db.pragma(`table_info(${table})`) as { name: string }[]).some(column => column.name === "id"))
        throw Error("Run the project foundation migrations first");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_tech_stacks (
        project_id INTEGER PRIMARY KEY NOT NULL REFERENCES projects(id),
        version INTEGER NOT NULL,
        rows_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_tech_stack_operations (
        project_id INTEGER NOT NULL REFERENCES projects(id),
        actor_id INTEGER NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        expected_version INTEGER NOT NULL,
        payload_hash TEXT NOT NULL,
        PRIMARY KEY(project_id, actor_id, operation_id)
      );
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)")
      .run("20261202_project_tech_stack_v1");
    if (db.pragma("quick_check", { simple: true }) !== "ok" || (db.pragma("foreign_key_check") as unknown[]).length)
      throw Error("Project tech stack migration failed database integrity checks");
  }).immediate();
  console.log("Project tech stack migration complete");
} finally {
  db.close();
}
