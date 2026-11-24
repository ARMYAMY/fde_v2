/**
 * 文本模型接口连接（多连接 + 首选/兜底模型）持久化。
 *
 * 三张表各管一段：`ai_service_configs`（单例）保留总开关/版本/深度思考/录音模型，
 * `ai_model_endpoints` 存每条连接（地址 + Key 密文 + 首选模型 + 兜底模型 + 优先级），
 * `schema_migrations` 记录幂等迁移，部署无需额外执行脚本（与 quote_confirmation 同款）。
 */
import type Database from "better-sqlite3";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { AiEndpointChecks } from "@contracts/aiService";

export const AI_ENDPOINTS_MIGRATION = "20261124_ai_model_endpoints_v1";

export const aiModelEndpoints = sqliteTable("ai_model_endpoints", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** 显示名称；界面里第一条即「首选连接」。 */
  label: text("label").notNull(),
  baseUrl: text("base_url"),
  encryptedKey: text("encrypted_key").notNull(),
  nonce: text("nonce").notNull(),
  authTag: text("auth_tag").notNull(),
  /** 首选模型；空 = 环境默认模型。 */
  model: text("model"),
  /** 兜底模型；空 = 该连接不做模型级兜底。 */
  fallbackModel: text("fallback_model"),
  /** 0 = 首选连接，1.. = 兜底连接，按升序依次尝试。 */
  priority: integer("priority").notNull().default(0),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  checksJson: text("checks_json", { mode: "json" })
    .$type<AiEndpointChecks | null>(),
  checkedAt: integer("checked_at", { mode: "timestamp" }),
  updatedBy: integer("updated_by").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export function migrateAiEndpointSchema(db: Database.Database): void {
  const hasMigrations = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
    )
    .get();
  if (
    hasMigrations &&
    db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(AI_ENDPOINTS_MIGRATION)
  )
    return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE TABLE IF NOT EXISTS ai_model_endpoints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT NOT NULL,
        base_url TEXT,
        encrypted_key TEXT NOT NULL,
        nonce TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        model TEXT,
        fallback_model TEXT,
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        checks_json TEXT,
        checked_at INTEGER,
        updated_by INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_model_endpoints_priority
        ON ai_model_endpoints(priority, id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${AI_ENDPOINTS_MIGRATION}');
    `);
  })();
}
