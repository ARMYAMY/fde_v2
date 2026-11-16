import type Database from "better-sqlite3";

/** Durable request deduplication and approvals bound to an immutable quote revision. */
export function migrateQuoteWrites(db: Database.Database) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    && db.prepare("SELECT 1 FROM schema_migrations WHERE id = '20261115_quote_write_safety_v1'").get()) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_write_requests (
        actor_user_id INTEGER NOT NULL REFERENCES users(id),
        operation TEXT NOT NULL CHECK(operation IN ('create', 'revise', 'duplicate')),
        request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
        request_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY(actor_user_id, operation, request_id)
      );
      CREATE TABLE IF NOT EXISTS quote_revision_approvals (
        quote_id INTEGER NOT NULL,
        revision_no INTEGER NOT NULL,
        revision_hash TEXT NOT NULL,
        approved_by INTEGER NOT NULL REFERENCES users(id),
        approved_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY(quote_id, revision_no),
        FOREIGN KEY(quote_id, revision_no) REFERENCES quote_revisions(quote_id, revision_no)
      );
      CREATE INDEX IF NOT EXISTS idx_quotes_amount_page ON quotes(total_cents DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_quotes_updated_page ON quotes(COALESCE(updated_at, 0) DESC, id DESC);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261115_quote_write_safety_v1');
    `);
  })();
}
