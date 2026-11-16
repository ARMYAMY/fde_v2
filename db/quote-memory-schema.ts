import type Database from "better-sqlite3";

/** Apply after migrate-quotes; safe to run repeatedly. */
export function migrateQuoteMemory(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_memory_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quote_id INTEGER NOT NULL REFERENCES quotes(id),
        revision_no INTEGER,
        kind TEXT NOT NULL CHECK(kind IN ('feedback', 'outcome')),
        content TEXT NOT NULL CHECK(length(trim(content)) BETWEEN 1 AND 4000),
        created_by INTEGER NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        FOREIGN KEY (quote_id) REFERENCES quotes(id)
      );
      CREATE INDEX IF NOT EXISTS idx_quote_memory_quote ON quote_memory_notes(quote_id, id DESC);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261113_quote_memory_v1');
    `);
  })();
}
