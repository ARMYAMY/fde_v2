/**
 * openJiuwen 知识库（自建轻量 KB）运行期表：文档 / 切块向量 / 同步任务 / 同步水位。
 *
 * 形态 A（接入方案建议书 §2）：fde_v2 → 同步 worker → 脱敏快照 + 商汤 embeddings
 * → 自建向量表（SQLite，余弦在应用层算；团队报价量级用不上 pgvector）。
 *
 * 建表沿用运行时幂等迁移（schema_migrations 记账），与 openjiuwen_configs /
 * quote_contracts 一致：部署不需要额外执行脚本。
 */
import type Database from "better-sqlite3";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261118_openjiuwen_kb_v1";

/** 知识库文档：一份脱敏后的业务快照（报价某修订 / 合同某状态）。 */
export const openjiuwenKbDocs = sqliteTable(
  "openjiuwen_kb_docs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 幂等主键：quote_revision:{quoteId}:{revisionNo} / quote_contract:{contractId}。 */
    docKey: text("doc_key").notNull(),
    /** quote_revision | quote_contract。 */
    sourceType: text("source_type").notNull(),
    quoteId: integer("quote_id"),
    revisionNo: integer("revision_no"),
    contractId: integer("contract_id"),
    /** 业务单号：只落内部库，不进模型上下文（出域前统一脱敏）。 */
    quoteNo: text("quote_no"),
    contractNo: text("contract_no"),
    title: text("title").notNull(),
    /** 客户身份只用于内部过滤与界面展示，正文/上下文里一律换成稳定别名。 */
    customerName: text("customer_name"),
    customerGroupId: integer("customer_group_id"),
    /** 客户出域别名（客户-ab12cd），同一客户稳定。 */
    customerAlias: text("customer_alias").notNull(),
    status: text("status").notNull().default("unknown"),
    /** 金额档（区间），永不落精确金额。 */
    amountBandLabel: text("amount_band_label").notNull(),
    amountBandMinCents: integer("amount_band_min_cents").notNull().default(0),
    amountBandMaxCents: integer("amount_band_max_cents").notNull().default(0),
    occurredAtMs: integer("occurred_at_ms").notNull(),
    /** 脱敏正文的内容哈希：同键同哈希直接跳过（幂等，不重复花向量额度）。 */
    contentHash: text("content_hash").notNull(),
    body: text("body").notNull(),
    metadataJson: text("metadata_json"),
    embeddingModel: text("embedding_model").notNull(),
    embeddingDim: integer("embedding_dim").notNull().default(0),
    chunkCount: integer("chunk_count").notNull().default(0),
    syncedAtMs: integer("synced_at_ms").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  table => [
    uniqueIndex("idx_oj_kb_docs_key").on(table.docKey),
    index("idx_oj_kb_docs_quote").on(table.quoteId, table.revisionNo),
    index("idx_oj_kb_docs_contract").on(table.contractId),
    index("idx_oj_kb_docs_customer").on(table.customerGroupId),
  ],
);

/** 切块与向量：召回时按 metadata 过滤，余弦相似度在应用层算。 */
export const openjiuwenKbChunks = sqliteTable(
  "openjiuwen_kb_chunks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    docId: integer("doc_id").notNull(),
    docKey: text("doc_key").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    text: text("text").notNull(),
    /** 向量以 JSON 存（维度固定 1024，文本量小，不引 embedding 扩展）。 */
    embeddingJson: text("embedding_json").notNull(),
    embeddingNorm: real("embedding_norm").notNull(),
    /** 冗余过滤列：避免召回时回表 join。 */
    sourceType: text("source_type").notNull(),
    customerGroupId: integer("customer_group_id"),
    customerAlias: text("customer_alias").notNull(),
    quoteId: integer("quote_id"),
    contractId: integer("contract_id"),
    status: text("status").notNull().default("unknown"),
    amountBandLabel: text("amount_band_label").notNull(),
    amountBandMinCents: integer("amount_band_min_cents").notNull().default(0),
    amountBandMaxCents: integer("amount_band_max_cents").notNull().default(0),
    occurredAtMs: integer("occurred_at_ms").notNull(),
    createdAtMs: integer("created_at_ms").notNull(),
  },
  table => [
    uniqueIndex("idx_oj_kb_chunks_doc_index").on(table.docId, table.chunkIndex),
    index("idx_oj_kb_chunks_doc").on(table.docKey),
    index("idx_oj_kb_chunks_customer").on(table.customerGroupId, table.occurredAtMs),
  ],
);

/**
 * 同步任务：一个业务快照一行，带状态机（pending → syncing → synced/skipped/failed）
 * 与错误退避，出问题能定位到具体报价/合同。
 */
export const openjiuwenKbSyncJobs = sqliteTable(
  "openjiuwen_kb_sync_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 与 docs.docKey 同键：任务重跑时按同一份快照覆盖。 */
    jobKey: text("job_key").notNull(),
    sourceType: text("source_type").notNull(),
    quoteId: integer("quote_id"),
    revisionNo: integer("revision_no"),
    contractId: integer("contract_id"),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAtMs: integer("next_attempt_at_ms").notNull().default(0),
    createdAtMs: integer("created_at_ms").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  table => [
    uniqueIndex("idx_oj_kb_jobs_key").on(table.jobKey),
    index("idx_oj_kb_jobs_status").on(table.status, table.nextAttemptAtMs),
  ],
);

/** 同步水位：quote_events.id / quote_contracts.updated_at（毫秒）。 */
export const openjiuwenKbSyncState = sqliteTable(
  "openjiuwen_kb_sync_state",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
);

export function migrateOpenjiuwenKb(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS openjiuwen_kb_docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_key TEXT NOT NULL,
        source_type TEXT NOT NULL,
        quote_id INTEGER,
        revision_no INTEGER,
        contract_id INTEGER,
        quote_no TEXT,
        contract_no TEXT,
        title TEXT NOT NULL,
        customer_name TEXT,
        customer_group_id INTEGER,
        customer_alias TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unknown',
        amount_band_label TEXT NOT NULL,
        amount_band_min_cents INTEGER NOT NULL DEFAULT 0,
        amount_band_max_cents INTEGER NOT NULL DEFAULT 0,
        occurred_at_ms INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        body TEXT NOT NULL,
        metadata_json TEXT,
        embedding_model TEXT NOT NULL,
        embedding_dim INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        synced_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_oj_kb_docs_key ON openjiuwen_kb_docs(doc_key);
      CREATE INDEX IF NOT EXISTS idx_oj_kb_docs_quote ON openjiuwen_kb_docs(quote_id, revision_no);
      CREATE INDEX IF NOT EXISTS idx_oj_kb_docs_contract ON openjiuwen_kb_docs(contract_id);
      CREATE INDEX IF NOT EXISTS idx_oj_kb_docs_customer ON openjiuwen_kb_docs(customer_group_id);

      CREATE TABLE IF NOT EXISTS openjiuwen_kb_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id INTEGER NOT NULL,
        doc_key TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        text TEXT NOT NULL,
        embedding_json TEXT NOT NULL,
        embedding_norm REAL NOT NULL,
        source_type TEXT NOT NULL,
        customer_group_id INTEGER,
        customer_alias TEXT NOT NULL,
        quote_id INTEGER,
        contract_id INTEGER,
        status TEXT NOT NULL DEFAULT 'unknown',
        amount_band_label TEXT NOT NULL,
        amount_band_min_cents INTEGER NOT NULL DEFAULT 0,
        amount_band_max_cents INTEGER NOT NULL DEFAULT 0,
        occurred_at_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_oj_kb_chunks_doc_index ON openjiuwen_kb_chunks(doc_id, chunk_index);
      CREATE INDEX IF NOT EXISTS idx_oj_kb_chunks_doc ON openjiuwen_kb_chunks(doc_key);
      CREATE INDEX IF NOT EXISTS idx_oj_kb_chunks_customer ON openjiuwen_kb_chunks(customer_group_id, occurred_at_ms);

      CREATE TABLE IF NOT EXISTS openjiuwen_kb_sync_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_key TEXT NOT NULL,
        source_type TEXT NOT NULL,
        quote_id INTEGER,
        revision_no INTEGER,
        contract_id INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        next_attempt_at_ms INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_oj_kb_jobs_key ON openjiuwen_kb_sync_jobs(job_key);
      CREATE INDEX IF NOT EXISTS idx_oj_kb_jobs_status ON openjiuwen_kb_sync_jobs(status, next_attempt_at_ms);

      CREATE TABLE IF NOT EXISTS openjiuwen_kb_sync_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
