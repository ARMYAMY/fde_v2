/**
 * 可信知识问答检索表与 FTS5 索引的共享建表逻辑（幂等）。
 *
 * CLI（db/migrate-knowledge.ts）与运行时（api/services/knowledgeIndex.ts）共用，
 * 保证全新部署与旧库升级走同一份 DDL，不会出现“CLI 建了、运行时认不出”。
 */
import type Database from "better-sqlite3";

export const KNOWLEDGE_MIGRATION_ID = "20260924_trusted_knowledge_v1";

export const KNOWLEDGE_SCHEMA_HINT =
  "知识索引尚未初始化：请先执行 node dist/migrate-knowledge.js（本地可用 pnpm exec tsx db/migrate-knowledge.ts），完成后即可使用 AI 知识问答。";

export type KnowledgeSchemaState = {
  /** knowledge_chunks / knowledge_index_meta / knowledge_chunks_fts 三张表都存在。 */
  tablesReady: boolean;
  hasChunksTable: boolean;
  hasMetaTable: boolean;
  hasFtsTable: boolean;
  /** FTS 建表 SQL 中的 tokenize 参数；不存在时为 null。 */
  ftsTokenize: string | null;
  /** FTS 使用 trigram 分词，才能命中 3 字以上中文子词。 */
  trigram: boolean;
};

const CHUNKS_DDL = `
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
  CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_customer
    ON knowledge_chunks(customer_id, source_type);

  CREATE TABLE IF NOT EXISTS knowledge_index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
`;

const FTS_DDL = `CREATE VIRTUAL TABLE knowledge_chunks_fts USING fts5(
  title,
  content,
  tokenize='trigram'
)`;

function readFtsSql(sqlite: Database.Database): string | null {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_chunks_fts'")
    .get() as { sql: string | null } | undefined;
  return row?.sql ?? null;
}

function parseTokenize(sql: string | null): string | null {
  if (!sql) return null;
  const match = sql.match(/tokenize\s*=\s*(?:'|")([^'"]+)/i);
  return match?.[1]?.trim().toLowerCase() ?? null;
}

export function inspectKnowledgeSchema(sqlite: Database.Database): KnowledgeSchemaState {
  const tables = sqlite
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name IN ('knowledge_chunks', 'knowledge_index_meta', 'knowledge_chunks_fts')`,
    )
    .all() as { name: string }[];
  const names = new Set(tables.map((row) => row.name));
  const ftsSql = readFtsSql(sqlite);
  const ftsTokenize = parseTokenize(ftsSql);
  const hasChunksTable = names.has("knowledge_chunks");
  const hasMetaTable = names.has("knowledge_index_meta");
  const hasFtsTable = names.has("knowledge_chunks_fts");
  return {
    tablesReady: hasChunksTable && hasMetaTable && hasFtsTable,
    hasChunksTable,
    hasMetaTable,
    hasFtsTable,
    ftsTokenize,
    trigram: Boolean(ftsTokenize && /trigram/i.test(ftsTokenize)),
  };
}

/**
 * 旧库的 FTS 若用 unicode61 建表，`CREATE VIRTUAL TABLE IF NOT EXISTS` 不会升级。
 * 这里在同一事务里重建 FTS，只重写派生索引；knowledge_chunks 原文不动，
 * 任一步失败整体回滚，旧 FTS 仍可用。
 */
function rebuildFtsWithTrigram(sqlite: Database.Database) {
  const existingSql = readFtsSql(sqlite);
  if (!existingSql || !/\bfts5\b/i.test(existingSql)) {
    throw new Error("knowledge_chunks_fts 不是 FTS5 表，拒绝自动删除；请人工确认后运行 migrate-knowledge");
  }
  sqlite.transaction(() => {
    sqlite.exec("DROP TABLE IF EXISTS knowledge_chunks_fts_trigram_new;");
    sqlite.exec(
      "CREATE VIRTUAL TABLE knowledge_chunks_fts_trigram_new USING fts5(title, content, tokenize='trigram');",
    );
    sqlite.exec(`
      INSERT INTO knowledge_chunks_fts_trigram_new(rowid, title, content)
      SELECT id, title, content FROM knowledge_chunks
    `);
    sqlite.exec("DROP TABLE knowledge_chunks_fts;");
    sqlite.exec("ALTER TABLE knowledge_chunks_fts_trigram_new RENAME TO knowledge_chunks_fts;");
  })();
}

/**
 * 幂等补齐知识索引 schema：
 * 1. 建 knowledge_chunks / meta / 迁移记录；
 * 2. 缺 FTS 则创建 trigram 版本；
 * 3. 已有 FTS 但不是 trigram 则安全重建；
 * 4. 记录迁移 ID（INSERT OR IGNORE，重复执行不重复记账）。
 */
export function ensureKnowledgeSchema(sqlite: Database.Database): KnowledgeSchemaState {
  sqlite.exec(CHUNKS_DDL);

  const ftsSql = readFtsSql(sqlite);
  if (!ftsSql) {
    sqlite.exec(FTS_DDL);
  } else {
    const tokenize = parseTokenize(ftsSql);
    if (!tokenize || !/trigram/i.test(tokenize)) {
      rebuildFtsWithTrigram(sqlite);
    }
  }

  sqlite
    .prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)")
    .run(KNOWLEDGE_MIGRATION_ID);

  return inspectKnowledgeSchema(sqlite);
}
