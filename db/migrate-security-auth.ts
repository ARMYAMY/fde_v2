/** Security baseline A: account state classification and audit log table (idempotent). */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261009_security_auth_v1";
const db = new Database(DB_PATH);

db.exec(`
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch())
);
`);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      source TEXT NOT NULL DEFAULT 'human',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
      ON audit_logs(entity_type, entity_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
      ON audit_logs(actor_user_id, created_at);
  `);

  const candidates = db
    .prepare(`
      SELECT u.id
      FROM users u
      WHERE u.status = 'rejected'
        AND EXISTS (
          SELECT 1 FROM login_logs l
          WHERE l.user_id = u.id AND l.success = 1
        )
      ORDER BY u.id
    `)
    .all() as { id: number }[];

  const update = db.prepare(`
    UPDATE users
    SET status = 'disabled', token_version = token_version + 1
    WHERE id = ? AND status = 'rejected'
  `);
  const audit = db.prepare(`
    INSERT INTO audit_logs (
      actor_user_id, entity_type, entity_id, action,
      before_json, after_json, source
    ) VALUES (NULL, 'user', ?, 'account.migrated_to_disabled', ?, ?, 'system')
  `);
  for (const candidate of candidates) {
    const result = update.run(candidate.id);
    if (result.changes === 1) {
      audit.run(
        candidate.id,
        JSON.stringify({ status: "rejected" }),
        JSON.stringify({ status: "disabled" })
      );
    }
  }

  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(MIGRATION_ID);
  return candidates.map((candidate) => candidate.id);
});

try {
  const migratedIds = migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);

  const counts = db
    .prepare("SELECT status, count(*) AS count FROM users GROUP BY status ORDER BY status")
    .all() as { status: string; count: number }[];
  const reviewIds = db
    .prepare("SELECT id FROM users WHERE status = 'rejected' ORDER BY id")
    .all() as { id: number }[];
  console.log(`[migrate-security-auth] applied: ${MIGRATION_ID}`);
  console.log(`[migrate-security-auth] migratedDisabledIds=${JSON.stringify(migratedIds)}`);
  console.log(`[migrate-security-auth] manualReviewIds=${JSON.stringify(reviewIds.map((row) => row.id))}`);
  console.log(`[migrate-security-auth] statusCounts=${JSON.stringify(counts)}`);
  console.log("[migrate-security-auth] quick_check=ok");
} finally {
  db.close();
}
