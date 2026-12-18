/** Workspace project plan: additive phases, tasks and requirement links. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261012_workspace_project_plan_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS project_plan_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      parent_id INTEGER,
      item_type TEXT NOT NULL CHECK (item_type IN ('phase','task')),
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      owner_user_id INTEGER,
      assigned_by INTEGER,
      assigned_at INTEGER,
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
      status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started','in_progress','blocked','done','cancelled')),
      progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
      planned_start_date TEXT,
      planned_end_date TEXT,
      actual_start_at INTEGER,
      actual_end_at INTEGER,
      estimated_days INTEGER,
      expected_outcome TEXT,
      actual_outcome TEXT,
      dependency_note TEXT,
      blocker_note TEXT,
      notes TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (parent_id) REFERENCES project_plan_items(id),
      FOREIGN KEY (owner_user_id) REFERENCES users(id),
      FOREIGN KEY (assigned_by) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_plan_code ON project_plan_items(project_id,code);
    CREATE INDEX IF NOT EXISTS idx_project_plan_hierarchy ON project_plan_items(project_id,parent_id,sort_order,id);
    CREATE INDEX IF NOT EXISTS idx_project_plan_owner_status ON project_plan_items(owner_user_id,status,id);

    CREATE TABLE IF NOT EXISTS project_task_requirement_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      task_id INTEGER NOT NULL,
      requirement_id INTEGER NOT NULL,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (task_id) REFERENCES project_plan_items(id),
      FOREIGN KEY (requirement_id) REFERENCES requirements(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_task_requirement_unique
      ON project_task_requirement_links(task_id,requirement_id);
    CREATE INDEX IF NOT EXISTS idx_project_task_requirement_project
      ON project_task_requirement_links(project_id,requirement_id,task_id);

    CREATE TABLE IF NOT EXISTS project_plan_item_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      old_value_json TEXT,
      new_value_json TEXT,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (item_id) REFERENCES project_plan_items(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_plan_events_item
      ON project_plan_item_events(item_id,id);

    INSERT OR IGNORE INTO schema_migrations (id) VALUES ('${MIGRATION_ID}');
  `);
  // Existing projects keep their original task links, including ambiguous legacy links.
  for (const table of ["requirements", "project_plan_items"]) {
    const columns = db.pragma(`table_info(${table})`) as { name: string }[];
    if (!columns.some(column => column.name === "deleted_at"))
      db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_at INTEGER`);
    if (!columns.some(column => column.name === "deleted_by"))
      db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_by INTEGER REFERENCES users(id)`);
  }
  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)")
    .run("20261203_requirement_task_deletion_v1");
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length) throw new Error(`foreign_key_check found ${foreignKeyErrors.length} error(s)`);
  const tables = ["project_plan_items", "project_task_requirement_links", "project_plan_item_events"];
  const counts = Object.fromEntries(tables.map(table => [table, (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count]));
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", foreignKeyErrors: 0, counts }));
} finally {
  db.close();
}
