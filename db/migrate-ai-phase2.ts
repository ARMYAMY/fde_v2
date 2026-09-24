/**
 * AI 赋能第二部分：任务协同迁移（幂等，可重复执行）。
 *
 * 用法：DATABASE_PATH=/path/to/fde_training.db node dist/migrate-ai-phase2.js
 */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20260924_task_collaboration_v1";
const db = new Database(DB_PATH);

function columnExists(table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns.some((item) => item.name === column);
}

function addColumnIfMissing(table: string, column: string, definition: string) {
  if (columnExists(table, column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  console.log(`[migrate-ai-phase2] added ${table}.${column}`);
}

db.exec(`
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch())
);
`);

const migrate = db.transaction(() => {
  addColumnIfMissing("action_items", "assignee_user_id", "INTEGER");
  addColumnIfMissing("action_items", "assigned_by", "INTEGER");
  addColumnIfMissing("action_items", "assigned_at", "INTEGER");
  addColumnIfMissing("action_items", "priority", "TEXT NOT NULL DEFAULT 'normal'");
  addColumnIfMissing("action_items", "notes", "TEXT");
  addColumnIfMissing("action_items", "source_type", "TEXT NOT NULL DEFAULT 'visit_commitment'");
  addColumnIfMissing("action_items", "source_ref_id", "INTEGER");
  addColumnIfMissing("action_items", "created_by", "INTEGER");
  addColumnIfMissing("action_items", "completed_at", "INTEGER");
  addColumnIfMissing("action_items", "version", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("action_items", "proposed_assignee_role", "TEXT");
  addColumnIfMissing("action_items", "proposed_priority", "TEXT");
  addColumnIfMissing("action_items", "assignment_proposal_reason", "TEXT");

  db.exec(`
  CREATE TABLE IF NOT EXISTS group_role_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_group_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    updated_by INTEGER NOT NULL,
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch())
  );

  CREATE UNIQUE INDEX IF NOT EXISTS uq_group_role_assignment
    ON group_role_assignments(customer_group_id, role);
  CREATE INDEX IF NOT EXISTS idx_group_role_user
    ON group_role_assignments(user_id);

  CREATE TABLE IF NOT EXISTS action_item_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action_item_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    old_value_json TEXT,
    new_value_json TEXT,
    created_by INTEGER NOT NULL,
    created_at INTEGER DEFAULT (unixepoch())
  );

  CREATE INDEX IF NOT EXISTS idx_action_item_events_item
    ON action_item_events(action_item_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_action_items_assignee_status_due
    ON action_items(assignee_user_id, status, due_date);
  CREATE INDEX IF NOT EXISTS idx_action_items_source
    ON action_items(source_type, source_ref_id);
  `);

  db.exec(`
    UPDATE action_items
    SET source_ref_id = source_visit_id
    WHERE source_ref_id IS NULL AND source_type = 'visit_commitment'
  `);

  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)"
  ).run(MIGRATION_ID);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") {
    throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  }
  console.log(`[migrate-ai-phase2] applied: ${MIGRATION_ID}`);
  console.log("[migrate-ai-phase2] quick_check=ok");
} finally {
  db.close();
}

