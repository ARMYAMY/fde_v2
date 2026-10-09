/** Workspace phase 1: transactional outbox and durable background job primitives. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261009_workspace_queues_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS domain_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      aggregate_type TEXT NOT NULL,
      aggregate_id INTEGER NOT NULL,
      aggregate_version INTEGER NOT NULL,
      unique_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','processing','done','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 8,
      available_at INTEGER NOT NULL DEFAULT (unixepoch()),
      locked_at INTEGER,
      run_token TEXT,
      last_error TEXT,
      processed_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_domain_outbox_unique_key ON domain_outbox(unique_key);
    CREATE INDEX IF NOT EXISTS idx_domain_outbox_claim ON domain_outbox(status,available_at,id);
    CREATE INDEX IF NOT EXISTS idx_domain_outbox_aggregate
      ON domain_outbox(aggregate_type,aggregate_id,aggregate_version);

    CREATE TABLE IF NOT EXISTS background_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_type TEXT NOT NULL,
      business_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      result_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','running','done','failed','cancelled')),
      progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
      step TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      available_at INTEGER NOT NULL DEFAULT (unixepoch()),
      locked_at INTEGER,
      run_token TEXT,
      last_error TEXT,
      created_by INTEGER,
      completed_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_background_jobs_business_key
      ON background_jobs(business_key);
    CREATE INDEX IF NOT EXISTS idx_background_jobs_claim
      ON background_jobs(status,available_at,id);
    CREATE INDEX IF NOT EXISTS idx_background_jobs_type_status
      ON background_jobs(job_type,status,id);

    INSERT OR IGNORE INTO schema_migrations (id) VALUES ('${MIGRATION_ID}');
  `);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length > 0) {
    throw new Error(`PRAGMA foreign_key_check found ${foreignKeyErrors.length} error(s)`);
  }
  const counts = Object.fromEntries(
    ["domain_outbox", "background_jobs"].map((table) => [
      table,
      (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count,
    ])
  );
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", counts }));
} finally {
  db.close();
}
