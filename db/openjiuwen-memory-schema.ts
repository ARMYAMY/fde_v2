/**
 * openJiuwen 记忆沉淀任务表：业务状态确认后入队，由 worker 调用专用智能体触发平台自动萃取。
 * 运行时幂等迁移；job_key 保证一次状态变化只沉淀一次。
 */
import type Database from "better-sqlite3";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261120_openjiuwen_memory_v1";

export const openJiuwenMemoryJobs = sqliteTable(
  "openjiuwen_memory_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** quote:{quoteId}:{revisionNo}:{status} / contract:{contractId}:{status} */
    jobKey: text("job_key").notNull().unique(),
    sourceType: text("source_type").notNull(),
    quoteId: integer("quote_id"),
    contractId: integer("contract_id"),
    revisionNo: integer("revision_no"),
    triggerStatus: text("trigger_status").notNull(),
    /** pending / submitting / submitted / failed */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAtMs: integer("next_attempt_at_ms").notNull().default(0),
    memoryRepositoryId: text("memory_repository_id"),
    memoryAgentShortCode: text("memory_agent_short_code"),
    requestId: text("request_id"),
    responseBrief: text("response_brief"),
    createdAtMs: integer("created_at_ms").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  table => [
    index("oj_memory_jobs_status_idx").on(table.status, table.nextAttemptAtMs),
    index("oj_memory_jobs_quote_idx").on(table.quoteId, table.revisionNo),
    index("oj_memory_jobs_contract_idx").on(table.contractId),
  ],
);

function ensureSchemaMigrations(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))"
  );
}

export function migrateOpenJiuwenMemory(db: Database.Database): void {
  ensureSchemaMigrations(db);
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS openjiuwen_memory_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_key TEXT NOT NULL UNIQUE,
        source_type TEXT NOT NULL,
        quote_id INTEGER,
        contract_id INTEGER,
        revision_no INTEGER,
        trigger_status TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        next_attempt_at_ms INTEGER NOT NULL DEFAULT 0,
        memory_repository_id TEXT,
        memory_agent_short_code TEXT,
        request_id TEXT,
        response_brief TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS oj_memory_jobs_status_idx ON openjiuwen_memory_jobs(status, next_attempt_at_ms);
      CREATE INDEX IF NOT EXISTS oj_memory_jobs_quote_idx ON openjiuwen_memory_jobs(quote_id, revision_no);
      CREATE INDEX IF NOT EXISTS oj_memory_jobs_contract_idx ON openjiuwen_memory_jobs(contract_id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
