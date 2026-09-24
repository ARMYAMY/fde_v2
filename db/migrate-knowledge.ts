/**
 * AI 赋能第二轮：可信知识问答检索表与 FTS5 索引（幂等）。
 *
 * 用法：DATABASE_PATH=/path/to/fde_training.db node dist/migrate-knowledge.js
 */
import Database from "better-sqlite3";
import path from "path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20260924_trusted_knowledge_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS knowledge_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_key TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL DEFAULT 0,
      customer_group_id INTEGER,
      customer_id INTEGER,
      customer_name TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      source_updated_at INTEGER,
      indexed_at INTEGER NOT NULL DEFAULT (unixepoch()),
      visibility TEXT NOT NULL DEFAULT 'internal'
    );

    CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_group
      ON knowledge_chunks(customer_group_id, source_type);
    CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_source
      ON knowledge_chunks(source_type, source_id);

    CREATE TABLE IF NOT EXISTS knowledge_index_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunks_fts USING fts5(
      title,
      content,
      tokenize='trigram'
    );
  `);

  db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(MIGRATION_ID);
});

try {
  migrate();
  const ftsOk = db
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='knowledge_chunks_fts'")
    .get() as { n: number };
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (ftsOk.n !== 1) throw new Error("FTS5 table was not created");
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  console.log(`[migrate-knowledge] applied: ${MIGRATION_ID}`);
  console.log("[migrate-knowledge] fts5=ok quick_check=ok");
} finally {
  db.close();
}
