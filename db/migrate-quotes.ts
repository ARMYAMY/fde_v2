/** 记忆AI 报价系统：价目表版本、报价修订快照与报价过程事件。可重复执行。 */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH =
  process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261112_quote_system_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS quote_price_books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      currency TEXT NOT NULL DEFAULT 'CNY',
      rules_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      note TEXT,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      activated_at INTEGER,
      retired_at INTEGER,
      FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_price_books_name_version
      ON quote_price_books(name, version);
    CREATE INDEX IF NOT EXISTS idx_quote_price_books_status
      ON quote_price_books(status, id);

    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_no TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_group_id INTEGER,
      project_id INTEGER,
      owner_user_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      currency TEXT NOT NULL DEFAULT 'CNY',
      presentation_json TEXT,
      current_revision_no INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(owner_user_id) REFERENCES users(id),
      FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_quotes_owner ON quotes(owner_user_id, id);
    CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(status, id);

    CREATE TABLE IF NOT EXISTS quote_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL,
      revision_no INTEGER NOT NULL,
      price_book_id INTEGER NOT NULL,
      price_book_version INTEGER NOT NULL,
      price_book_hash TEXT NOT NULL,
      pricing_version TEXT NOT NULL,
      input_json TEXT NOT NULL,
      breakdown_json TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL,
      discount_cents INTEGER NOT NULL,
      tax_cents INTEGER NOT NULL,
      total_cents INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      change_note TEXT,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(quote_id) REFERENCES quotes(id),
      FOREIGN KEY(price_book_id) REFERENCES quote_price_books(id),
      FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_revisions_no
      ON quote_revisions(quote_id, revision_no);
    CREATE INDEX IF NOT EXISTS idx_quote_revisions_created
      ON quote_revisions(quote_id, created_at);

    CREATE TABLE IF NOT EXISTS quote_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL,
      revision_no INTEGER,
      event_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      metadata_json TEXT,
      actor_user_id INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(quote_id) REFERENCES quotes(id),
      FOREIGN KEY(actor_user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_quote_events_timeline
      ON quote_events(quote_id, id);

    CREATE TABLE IF NOT EXISTS quote_memory_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL,
      revision_no INTEGER,
      kind TEXT NOT NULL CHECK(kind IN ('feedback', 'outcome')),
      content TEXT NOT NULL CHECK(length(trim(content)) BETWEEN 1 AND 4000),
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (quote_id) REFERENCES quotes(id)
    );
    CREATE INDEX IF NOT EXISTS idx_quote_memory_quote
      ON quote_memory_notes(quote_id, id);

    CREATE TABLE IF NOT EXISTS quote_retro_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL CHECK(length(trim(project)) BETWEEN 1 AND 200),
      quoted_days REAL NOT NULL CHECK(quoted_days >= 0.5),
      actual_days REAL NOT NULL CHECK(actual_days >= 0.5),
      note TEXT CHECK(note IS NULL OR length(note) <= 500),
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_quote_retro_created
      ON quote_retro_samples(created_at DESC);

    CREATE TABLE IF NOT EXISTS quote_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261113_quote_memory_v1');
    INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261114_quote_retro_v1');
  `);
});

migrate();
db.close();
console.log(`[migrate-quotes] applied ${MIGRATION_ID} to ${DB_PATH}`);
