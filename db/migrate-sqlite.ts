import Database from "better-sqlite3";

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";
const db = new Database(DB_PATH);

console.log(`Migrating database at ${DB_PATH}...`);

// 1. Add stage_id to customers table
const hasStageId = db.prepare(
  "SELECT 1 FROM pragma_table_info('customers') WHERE name = 'stage_id'"
).get();
if (!hasStageId) {
  db.exec(`ALTER TABLE customers ADD COLUMN stage_id INTEGER;`);
  console.log("  Added: customers.stage_id");
} else {
  console.log("  Already exists: customers.stage_id");
}

// Also check for user_id, created_by_name, meeting_context (may not exist in older DBs)
for (const col of ['user_id', 'created_by_name', 'meeting_context']) {
  const exists = db.prepare(
    `SELECT 1 FROM pragma_table_info('customers') WHERE name = '${col}'`
  ).get();
  if (!exists) {
    db.exec(`ALTER TABLE customers ADD COLUMN ${col} TEXT;`);
    console.log(`  Added: customers.${col}`);
  }
}

// 2. Create stages table
db.exec(`
CREATE TABLE IF NOT EXISTS stages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  order INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#94a3b8',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER DEFAULT (unixepoch())
);
`);
console.log("  Created/verified: stages");

// 3. Create customer_stage_history table
db.exec(`
CREATE TABLE IF NOT EXISTS customer_stage_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  from_stage_id INTEGER,
  to_stage_id INTEGER NOT NULL,
  changed_at INTEGER DEFAULT (unixepoch()),
  changed_by INTEGER,
  note TEXT
);
`);
console.log("  Created/verified: customer_stage_history");

// 4. Create weekly_progress table
db.exec(`
CREATE TABLE IF NOT EXISTS weekly_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  week_start TEXT NOT NULL,
  customer_dynamic TEXT,
  our_action TEXT,
  next_plan TEXT,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch()),
  UNIQUE(customer_id, week_start)
);
`);
console.log("  Created/verified: weekly_progress");

// 5. Create milestones table
db.exec(`
CREATE TABLE IF NOT EXISTS milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'milestone',
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'upcoming',
  note TEXT,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);
`);
console.log("  Created/verified: milestones");

// 6. Seed default stages if empty
const stageCount = db.prepare("SELECT COUNT(*) as c FROM stages").get() as { c: number };
if (stageCount.c === 0) {
  const defaultStages = [
    { name: '初次接触', order: 1, color: '#94a3b8', is_default: 1 },
    { name: '需求确认', order: 2, color: '#3b82f6', is_default: 0 },
    { name: '试用阶段', order: 3, color: '#eab308', is_default: 0 },
    { name: '商务谈判', order: 4, color: '#f97316', is_default: 0 },
    { name: '签约交付', order: 5, color: '#22c55e', is_default: 0 },
  ];
  const insert = db.prepare(
    "INSERT INTO stages (name, 'order', color, is_default) VALUES (?, ?, ?, ?)"
  );
  for (const s of defaultStages) {
    insert.run(s.name, s.order, s.color, s.is_default);
  }
  console.log("  Seeded 5 default stages");
}

console.log("Migration complete!");
db.close();
