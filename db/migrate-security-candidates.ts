/** Security baseline C: reviewed AI extraction candidates (idempotent). */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261009_security_candidates_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS extraction_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_type TEXT NOT NULL,
      operation TEXT NOT NULL,
      customer_group_id INTEGER NOT NULL,
      source_visit_id INTEGER NOT NULL,
      source_summary_id INTEGER NOT NULL,
      target_entity_id INTEGER,
      payload_version INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      evidence_quote TEXT NOT NULL,
      evidence_start INTEGER,
      evidence_end INTEGER,
      dedupe_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      model TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      reviewed_by INTEGER,
      reviewed_at INTEGER,
      review_reason TEXT,
      accepted_entity_type TEXT,
      accepted_entity_id INTEGER,
      version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_extraction_candidates_dedupe
      ON extraction_candidates(dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_extraction_candidates_inbox
      ON extraction_candidates(customer_group_id, status, id);
    CREATE INDEX IF NOT EXISTS idx_extraction_candidates_visit
      ON extraction_candidates(source_visit_id, status, id);
  `);
  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(MIGRATION_ID);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const count = db.prepare("SELECT count(*) AS count FROM extraction_candidates").get();
  console.log(`[migrate-security-candidates] applied: ${MIGRATION_ID}`);
  console.log(`[migrate-security-candidates] count=${JSON.stringify(count)}`);
  console.log("[migrate-security-candidates] quick_check=ok");
} finally {
  db.close();
}
