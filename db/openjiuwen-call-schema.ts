/**
 * openJiuwen 中台 agent 调用审计：运行时幂等建表，与 quote_confirmation_docs 同模式。
 * 只落有界元数据（requestId/channel/status/耗时/规模），不落 query 原文与回答文本。
 */
import type Database from "better-sqlite3";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261117_openjiuwen_calls_v1";

export const openJiuwenAgentCalls = sqliteTable(
  "openjiuwen_agent_calls",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 集成层 randomUUID；同一次调用成功/降级共用一个 id 便于对账。 */
    requestId: text("request_id").notNull(),
    quoteId: integer("quote_id"),
    contractId: integer("contract_id"),
    /** 调用入口标识：advice_narrative | optimize_note | contract_review。 */
    channel: text("channel").notNull().default("advice_narrative"),
    shortCode: text("short_code").notNull(),
    /** success | fallback。 */
    status: text("status").notNull(),
    /** config|auth|network|protocol|agent|null（成功时）。 */
    fallbackKind: text("fallback_kind"),
    toolCount: integer("tool_count").notNull().default(0),
    textLength: integer("text_length").notNull().default(0),
    latencyMs: integer("latency_ms").notNull(),
    createdAtMs: integer("created_at_ms").notNull(),
  },
  table => [
    index("oj_calls_created_idx").on(table.createdAtMs),
    index("oj_calls_status_idx").on(table.status),
    index("oj_calls_channel_idx").on(table.channel),
  ],
);

export function migrateOpenJiuwenCalls(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS openjiuwen_agent_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL,
        quote_id INTEGER,
        contract_id INTEGER,
        channel TEXT NOT NULL DEFAULT 'advice_narrative',
        short_code TEXT NOT NULL,
        status TEXT NOT NULL,
        fallback_kind TEXT,
        tool_count INTEGER NOT NULL DEFAULT 0,
        text_length INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS oj_calls_created_idx ON openjiuwen_agent_calls(created_at_ms);
      CREATE INDEX IF NOT EXISTS oj_calls_status_idx ON openjiuwen_agent_calls(status);
      CREATE INDEX IF NOT EXISTS oj_calls_channel_idx ON openjiuwen_agent_calls(channel);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
