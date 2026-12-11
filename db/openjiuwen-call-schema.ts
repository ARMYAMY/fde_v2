/**
 * openJiuwen 中台 agent 调用审计：运行时幂等建表，与 quote_confirmation_docs 同模式。
 * 只落有界元数据（requestId/channel/status/耗时/规模），不落 query 原文与回答文本。
 */
import type Database from "better-sqlite3";
import { managedRuntimeSchemaReady } from "./managed-schema";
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
    /** 谁触发的（users.id；系统定时任务为 null）。 */
    userId: integer("user_id"),
    /** 触发时的登录名（脱敏快照，用户被删也能看懂）。 */
    username: text("username"),
    /** 触发页面/入口的人话名称（如 报价建议 / 合同审查 / AI 改价）。 */
    originLabel: text("origin_label"),
    /** 业务单号快照：报价编号/合同编号（只存编号，不存金额与正文）。 */
    quoteNo: text("quote_no"),
    contractNo: text("contract_no"),
    /** 失败/降级类型及 HTTP 状态码，不存上游原文。 */
    errorBrief: text("error_brief"),
    /** 旧客户端兼容列，敏感正文已清空。 */
    queryBrief: text("query_brief"),
    /** 运行来源：runtime=真实调用；test=单测/联调写入（默认过滤，避免污染审计）。 */
    source: text("source").notNull().default("runtime"),
  },
  table => [
    index("oj_calls_created_idx").on(table.createdAtMs),
    index("oj_calls_status_idx").on(table.status),
    index("oj_calls_channel_idx").on(table.channel),
    index("oj_calls_source_id_idx").on(table.source, table.id),
  ],
);

export const MIGRATION_ID_V2 = "20261118_openjiuwen_calls_v2";
export const MIGRATION_ID_V3 = "20261118_openjiuwen_calls_v3";
export const MIGRATION_ID_V4 = "20261120_openjiuwen_calls_source_idx_v4";
const AUDIT_PRIVACY_MIGRATION = "20261118_openjiuwen_audit_metadata_v1";

export function migrateOpenJiuwenCalls(db: Database.Database): void {
  if (managedRuntimeSchemaReady(db)) return;
  // v1 已记账的老库只跳过 v1 段；v2（补上下文列）必须继续执行
  if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) db.transaction(() => {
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
        created_at_ms INTEGER NOT NULL,
        user_id INTEGER,
        username TEXT,
        origin_label TEXT,
        quote_no TEXT,
        contract_no TEXT,
        error_brief TEXT,
        query_brief TEXT
      );
      CREATE INDEX IF NOT EXISTS oj_calls_created_idx ON openjiuwen_agent_calls(created_at_ms);
      CREATE INDEX IF NOT EXISTS oj_calls_status_idx ON openjiuwen_agent_calls(status);
      CREATE INDEX IF NOT EXISTS oj_calls_channel_idx ON openjiuwen_agent_calls(channel);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
  // v2：老表补上下文列（幂等，逐列检查）
  if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID_V2)) {
    db.transaction(() => {
      const cols = db.pragma("table_info(openjiuwen_agent_calls)") as Array<{ name: string }>;
      const names = cols.map(c => c.name);
      const add: Array<[string, string]> = [
        ["user_id", "user_id INTEGER"],
        ["username", "username TEXT"],
        ["origin_label", "origin_label TEXT"],
        ["quote_no", "quote_no TEXT"],
        ["contract_no", "contract_no TEXT"],
        ["error_brief", "error_brief TEXT"],
        ["query_brief", "query_brief TEXT"],
      ];
      for (const [name, ddl] of add) {
        if (!names.includes(name)) db.exec(`ALTER TABLE openjiuwen_agent_calls ADD COLUMN ${ddl}`);
      }
      db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(MIGRATION_ID_V2);
    })();
  }
  // v3：只添加来源列。是否为测试只能由写入方标记，不能按耗时或上下文推断。
  if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID_V3)) {
    db.transaction(() => {
      const cols = db.pragma("table_info(openjiuwen_agent_calls)") as Array<{ name: string }>;
      if (!cols.some(column => column.name === "source")) {
        db.exec("ALTER TABLE openjiuwen_agent_calls ADD COLUMN source TEXT NOT NULL DEFAULT 'runtime'");
      }
      db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(MIGRATION_ID_V3);
    })();
  }
  if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(AUDIT_PRIVACY_MIGRATION)) {
    db.transaction(() => {
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(AUDIT_PRIVACY_MIGRATION)) return;
      db.exec(`UPDATE openjiuwen_agent_calls SET query_brief=NULL,
        error_brief=CASE WHEN fallback_kind IN ('config','auth','network','protocol','agent') THEN fallback_kind ELSE NULL END
        WHERE query_brief IS NOT NULL OR error_brief IS NOT NULL`);
      db.prepare("INSERT INTO schema_migrations(id) VALUES (?)").run(AUDIT_PRIVACY_MIGRATION);
    }).immediate();
  }
  if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID_V4)) {
    db.transaction(() => {
      db.exec("CREATE INDEX IF NOT EXISTS oj_calls_source_id_idx ON openjiuwen_agent_calls(source, id DESC)");
      db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(MIGRATION_ID_V4);
    })();
  }
}
