import type Database from "better-sqlite3";
import { managedQuoteSchemaReady } from "./managed-schema";

/** Durable request deduplication and approvals bound to an immutable quote revision. */
export function migrateQuoteWrites(db: Database.Database) {
  if (managedQuoteSchemaReady(db)) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'quote_approval_policy'").get()) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS quote_approval_policy (
          id INTEGER PRIMARY KEY CHECK (id = 1), amount_cents INTEGER CHECK (amount_cents > 0),
          approver_id INTEGER REFERENCES users(id), version INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS quote_approval_assignments (
          quote_id INTEGER NOT NULL, revision_no INTEGER NOT NULL, assignee_id INTEGER NOT NULL REFERENCES users(id),
          submitted_by INTEGER NOT NULL REFERENCES users(id),
          PRIMARY KEY (quote_id, revision_no),
          FOREIGN KEY (quote_id, revision_no) REFERENCES quote_revisions(quote_id, revision_no)
        );
        CREATE INDEX IF NOT EXISTS idx_quote_approval_assignee ON quote_approval_assignments (assignee_id, quote_id, revision_no);
      `);
    }).immediate();
  }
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
