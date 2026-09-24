/**
 * v2.1 数据迁移脚本（幂等，可重复执行）
 *
 * 用法：npx tsx db/migrate-v2.ts
 *
 * 1. 创建 5 张新表（IF NOT EXISTS）
 * 2. customers 表加 visit_at / customer_group_id 字段
 * 3. 历史数据回填：按 name 分组创建 customer_groups，回填 customer_group_id 与 visit_at
 */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);

console.log(`[migrate-v2] target: ${DB_PATH}`);

// ── 工具 ──────────────────────────────────────────────────

function tableExists(name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
    .get(name);
  return !!row;
}

function columnExists(table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

/** 客户名规范化：去空白、小写、全角转半角 */
export function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s　]+/g, "")
    .replace(/[（）]/g, (m) => (m === "（" ? "(" : ")"))
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    );
}

// ── 1. 新表 ───────────────────────────────────────────────

const DDL = `
CREATE TABLE IF NOT EXISTS customer_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS transcripts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL UNIQUE,
  content TEXT NOT NULL,
  segments_json TEXT,
  source TEXT NOT NULL DEFAULT 'upload',
  created_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS action_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_group_id INTEGER NOT NULL,
  source_visit_id INTEGER NOT NULL,
  source_summary_id INTEGER,
  fingerprint TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  owner TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  status_source TEXT NOT NULL DEFAULT 'ai',
  proposed_status TEXT,
  proposed_evidence TEXT,
  proposal_summary_id INTEGER,
  confirmed_by INTEGER,
  confirmed_at INTEGER,
  evidence_quote TEXT,
  evidence_start INTEGER,
  evidence_end INTEGER,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS visit_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  is_current INTEGER NOT NULL DEFAULT 1,
  summary_json TEXT NOT NULL,
  delta_json TEXT,
  prompt_version TEXT NOT NULL,
  model TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'done',
  error_msg TEXT,
  confirm_state TEXT NOT NULL DEFAULT 'ai_generated',
  created_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS visit_briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_group_id INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  is_current INTEGER NOT NULL DEFAULT 1,
  brief_json TEXT NOT NULL,
  notes TEXT,
  prompt_version TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'done',
  error_msg TEXT,
  created_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS analysis_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  customer_id INTEGER,
  customer_group_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  progress INTEGER NOT NULL DEFAULT 0,
  step TEXT NOT NULL DEFAULT 'idle',
  result_id INTEGER,
  error_msg TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER DEFAULT (unixepoch()),
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_action_items_group ON action_items(customer_group_id, status);
CREATE INDEX IF NOT EXISTS idx_visit_summaries_customer ON visit_summaries(customer_id, is_current);
CREATE INDEX IF NOT EXISTS idx_analysis_tasks_pending ON analysis_tasks(status, type);
`;

db.exec(DDL);
console.log("[migrate-v2] new tables OK");

// Existing v2.1 databases need the retry counter added explicitly because
// CREATE TABLE IF NOT EXISTS does not evolve an existing table.
if (!columnExists("analysis_tasks", "retry_count")) {
  db.exec(
    "ALTER TABLE analysis_tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0"
  );
  console.log("[migrate-v2] analysis_tasks.retry_count added");
} else {
  console.log("[migrate-v2] analysis_tasks.retry_count already exists");
}

// ── 2. customers 加字段（必须在相关索引之前）───────────────

if (!columnExists("customers", "visit_at")) {
  db.exec("ALTER TABLE customers ADD COLUMN visit_at INTEGER");
  console.log("[migrate-v2] customers.visit_at added");
}
if (!columnExists("customers", "customer_group_id")) {
  db.exec("ALTER TABLE customers ADD COLUMN customer_group_id INTEGER");
  console.log("[migrate-v2] customers.customer_group_id added");
}

db.exec(`
CREATE INDEX IF NOT EXISTS idx_customers_group ON customers(customer_group_id);
CREATE INDEX IF NOT EXISTS idx_customers_visit_at ON customers(visit_at);
`);

// ── 3. 历史数据回填 ───────────────────────────────────────

const backfill = db.transaction(() => {
  // 3a. 按 name 分组创建 customer_groups
  const customers = db
    .prepare("SELECT id, name, created_at, customer_group_id, visit_at FROM customers")
    .all() as {
    id: number;
    name: string;
    created_at: number;
    customer_group_id: number | null;
    visit_at: number | null;
  }[];

  const findGroup = db.prepare(
    "SELECT id FROM customer_groups WHERE normalized_name = ?"
  );
  const insertGroup = db.prepare(
    "INSERT INTO customer_groups (name, normalized_name) VALUES (?, ?)"
  );
  const updateCustomer = db.prepare(
    "UPDATE customers SET customer_group_id = ?, visit_at = COALESCE(visit_at, ?) WHERE id = ?"
  );

  let groupsCreated = 0;
  let customersLinked = 0;

  for (const c of customers) {
    // visit_at 用 created_at 兜底
    if (c.visit_at == null) {
      db.prepare("UPDATE customers SET visit_at = ? WHERE id = ?").run(
        c.created_at,
        c.id
      );
    }
    if (c.customer_group_id != null) continue;

    const norm = normalizeName(c.name);
    let group = findGroup.get(norm) as { id: number } | undefined;
    if (!group) {
      const r = insertGroup.run(c.name.trim(), norm);
      group = { id: Number(r.lastInsertRowid) };
      groupsCreated++;
    }
    updateCustomer.run(group.id, c.created_at, c.id);
    customersLinked++;
  }

  return { groupsCreated, customersLinked, total: customers.length };
});

const result = backfill();
console.log(
  `[migrate-v2] backfill: ${result.customersLinked}/${result.total} customers linked, ${result.groupsCreated} groups created`
);
console.log("[migrate-v2] done");
