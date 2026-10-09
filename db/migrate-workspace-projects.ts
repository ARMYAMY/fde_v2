/** Workspace phase 1: project foundation and nullable execution-object ownership. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261009_workspace_projects_v1";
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
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      customer_group_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      business_type TEXT NOT NULL DEFAULT 'opportunity'
        CHECK (business_type IN ('opportunity','project')),
      stage_id INTEGER,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','on_hold','completed','archived')),
      access_level TEXT NOT NULL DEFAULT 'internal'
        CHECK (access_level IN ('internal','restricted','confidential')),
      objective TEXT,
      owner_user_id INTEGER NOT NULL,
      risk_level TEXT NOT NULL DEFAULT 'low'
        CHECK (risk_level IN ('low','medium','high')),
      version INTEGER NOT NULL DEFAULT 0,
      memory_revision INTEGER NOT NULL DEFAULT 0,
      summary_status TEXT NOT NULL DEFAULT 'stale',
      summary_generated_from_revision INTEGER,
      start_at INTEGER,
      due_at INTEGER,
      completed_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      ,FOREIGN KEY (customer_group_id) REFERENCES customer_groups(id)
      ,FOREIGN KEY (stage_id) REFERENCES stages(id)
      ,FOREIGN KEY (owner_user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_code ON projects(code);
    CREATE INDEX IF NOT EXISTS idx_projects_customer_status
      ON projects(customer_group_id,status,id);
    CREATE INDEX IF NOT EXISTS idx_projects_owner_status
      ON projects(owner_user_id,status,id);
    CREATE INDEX IF NOT EXISTS idx_projects_updated ON projects(updated_at,id);

    CREATE TABLE IF NOT EXISTS project_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner','sales','fde','developer','reviewer','observer')),
      can_view_confidential INTEGER NOT NULL DEFAULT 0 CHECK (can_view_confidential IN (0,1)),
      created_by INTEGER NOT NULL,
      joined_at INTEGER NOT NULL DEFAULT (unixepoch()),
      left_at INTEGER,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      ,FOREIGN KEY (project_id) REFERENCES projects(id)
      ,FOREIGN KEY (user_id) REFERENCES users(id)
      ,FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_members_active
      ON project_members(project_id,user_id) WHERE left_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_project_members_user_active
      ON project_members(user_id,left_at,project_id);

    CREATE TABLE IF NOT EXISTS project_state_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      change_type TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      reason TEXT,
      changed_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
      ,FOREIGN KEY (project_id) REFERENCES projects(id)
      ,FOREIGN KEY (changed_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_state_history_project
      ON project_state_history(project_id,id);
  `);

  addColumn("action_items", "project_id", "INTEGER");
  addColumn("milestones", "project_id", "INTEGER");
  addColumn("weekly_progress", "project_id", "INTEGER");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_action_items_project ON action_items(project_id,id);
    CREATE INDEX IF NOT EXISTS idx_milestones_project ON milestones(project_id,id);
    CREATE INDEX IF NOT EXISTS idx_weekly_progress_project ON weekly_progress(project_id,id);
  `);
  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(MIGRATION_ID);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const counts = Object.fromEntries(
    ["projects", "project_members", "project_state_history", "action_items", "milestones", "weekly_progress"].map(
      (table) => [table, (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count]
    )
  );
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", counts }));
} finally {
  db.close();
}

