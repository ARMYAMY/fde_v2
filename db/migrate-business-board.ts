/** AI 赋能第三轮：商机/项目分型、转换历史与客户组里程碑（幂等）。 */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20260924_business_board_v1";
const db = new Database(DB_PATH);

function hasColumn(table: string, column: string) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((row) => row.name === column);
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
  `);
  addColumn("customer_groups", "primary_business_state", "TEXT NOT NULL DEFAULT 'opportunity'");
  addColumn("stages", "stage_type", "TEXT NOT NULL DEFAULT 'opportunity'");
  addColumn("milestones", "customer_group_id", "INTEGER");

  db.exec(`
    UPDATE stages SET stage_type = 'opportunity' WHERE stage_type IS NULL OR stage_type = '';
    UPDATE milestones
    SET customer_group_id = (
      SELECT customer_group_id FROM customers WHERE customers.id = milestones.customer_id
    )
    WHERE customer_group_id IS NULL;

    CREATE TABLE IF NOT EXISTS business_state_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_group_id INTEGER NOT NULL,
      from_state TEXT NOT NULL,
      to_state TEXT NOT NULL,
      from_stage_id INTEGER,
      to_stage_id INTEGER,
      changed_by INTEGER NOT NULL,
      note TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_business_state_history_group
      ON business_state_history(customer_group_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_milestones_group_date
      ON milestones(customer_group_id, date, status);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_milestone_action_item
      ON action_items(source_type, source_ref_id)
      WHERE source_type = 'milestone';
  `);

  const insertStage = db.prepare(`
    INSERT INTO stages (name, \`order\`, color, is_default, stage_type)
    SELECT ?, ?, ?, 0, 'project'
    WHERE NOT EXISTS (
      SELECT 1 FROM stages WHERE name = ? AND stage_type = 'project'
    )
  `);
  [
    ["启动", 6, "#0ea5e9"],
    ["方案设计", 7, "#6366f1"],
    ["实施", 8, "#8b5cf6"],
    ["验收", 9, "#14b8a6"],
    ["运维", 10, "#22c55e"],
  ].forEach(([name, order, color]) => insertStage.run(name, order, color, name));

  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(MIGRATION_ID);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  const projectStages = db.prepare("SELECT count(*) AS n FROM stages WHERE stage_type = 'project'").get() as { n: number };
  if (projectStages.n < 5) throw new Error("project stages are incomplete");
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  console.log(`[migrate-business-board] applied: ${MIGRATION_ID}`);
  console.log(`[migrate-business-board] projectStages=${projectStages.n} quick_check=ok`);
} finally {
  db.close();
}
