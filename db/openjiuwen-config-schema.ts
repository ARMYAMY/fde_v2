/**
 * openJiuwen 中台配置表（单行 id=1）：6 项接入参数 + 加密 client_secret + 测试结果。
 * 运行时幂等迁移（schema_migrations 记账），secret 密文复用 AI 配置同一主密钥体系。
 */
import type Database from "better-sqlite3";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261117_openjiuwen_config_v1";

export const openJiuwenConfigs = sqliteTable(
  "openjiuwen_configs",
  {
    id: integer("id").primaryKey(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    /** client_secret 密文（AES-256-GCM）；空 = 未配置 secret，回退 env。 */
    encryptedKey: text("encrypted_key"),
    nonce: text("nonce"),
    authTag: text("auth_tag"),
    authBase: text("auth_base"),
    realm: text("realm"),
    clientId: text("client_id"),
    gateway: text("gateway"),
    workspaceId: text("workspace_id"),
    agentShortCode: text("agent_shortcode"),
    /** 合同审查独立渠道；空 = 复用默认 agentShortCode。 */
    contractShortCode: text("contract_shortcode"),
    /** 业务入口路由（JSON）：{ moduleKey: { targets: [{kind, id}] } }；只存平台稳定 ID。 */
    routesJson: text("routes_json"),
    /** 中台知识库 id（GET /knowledges 列表不可用，只能按已知 id 访问）。 */
    knowledgeId: text("knowledge_id"),
    /** 多知识库挂载：[{id,label}] JSON；旧 knowledge_id 仍保留首个用于兼容。 */
    knowledgeTargetsJson: text("knowledge_targets_json"),
    /** 中台记忆库 id（memory_repositories）。 */
    memoryRepositoryId: text("memory_repository_id"),
    /** 多记忆库挂载：[{id,label}] JSON；旧 memory_repository_id 仍保留首个用于兼容。 */
    memoryTargetsJson: text("memory_targets_json"),
    /** 专用记忆沉淀智能体的网页渠道短码；与业务对话智能体分开，避免全量对话被萃取。 */
    memoryAgentShortCode: text("memory_agent_short_code"),
    /** 只读记忆桥接地址（非密文）。 */
    memoryBridgeUrl: text("memory_bridge_url"),
    /** 只读记忆桥接 Token 密文（AES-256-GCM，与 client_secret 同主密钥）。 */
    memoryBridgeTokenEncrypted: text("memory_bridge_token_encrypted"),
    memoryBridgeTokenNonce: text("memory_bridge_token_nonce"),
    memoryBridgeTokenTag: text("memory_bridge_token_tag"),
    checksJson: text("checks_json"),
    checkedAt: integer("checked_at", { mode: "timestamp" }),
    updatedBy: integer("updated_by"),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
    /** 乐观锁。 */
    version: integer("version").notNull().default(1),
  },
  table => [index("oj_config_version_idx").on(table.version)],
);

export const ROUTES_MIGRATION_ID = "20261119_openjiuwen_routes_v1";

/** 路由列迁移：独立记账 id，幂等；在 v1 之后执行，不影响既有列。 */
export function migrateOpenJiuwenRoutes(db: Database.Database): void {
  migrateOpenJiuwenConfig(db);
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(ROUTES_MIGRATION_ID)) return;
  db.transaction(() => {
    const columns = db.pragma("table_info(openjiuwen_configs)") as Array<{ name: string }>;
    if (!columns.some(column => column.name === "routes_json")) {
      db.exec("ALTER TABLE openjiuwen_configs ADD COLUMN routes_json TEXT");
    }
    db.exec(`INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${ROUTES_MIGRATION_ID}')`);
  })();
}

function ensureSchemaMigrations(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))"
  );
}

/** 表已存在时补齐后续版本新增的列；旧库升级与“先建表后加列”都能自愈。 */
function ensureConfigColumns(db: Database.Database): void {
  const columns = db.pragma("table_info(openjiuwen_configs)") as Array<{ name: string }>;
  const names = columns.map(column => column.name);
  const ensure = (name: string, ddl: string) => {
    if (!names.includes(name)) db.exec(`ALTER TABLE openjiuwen_configs ADD COLUMN ${ddl}`);
  };
  ensure("contract_shortcode", "contract_shortcode TEXT");
  ensure("routes_json", "routes_json TEXT");
  ensure("knowledge_id", "knowledge_id TEXT");
  ensure("knowledge_targets_json", "knowledge_targets_json TEXT");
  ensure("memory_repository_id", "memory_repository_id TEXT");
  ensure("memory_targets_json", "memory_targets_json TEXT");
  ensure("memory_agent_short_code", "memory_agent_short_code TEXT");
  ensure("memory_bridge_url", "memory_bridge_url TEXT");
  ensure("memory_bridge_token_encrypted", "memory_bridge_token_encrypted TEXT");
  ensure("memory_bridge_token_nonce", "memory_bridge_token_nonce TEXT");
  ensure("memory_bridge_token_tag", "memory_bridge_token_tag TEXT");
  ensure("checks_json", "checks_json TEXT");
  ensure("checked_at", "checked_at INTEGER");
  ensure("updated_by", "updated_by INTEGER");
  ensure("version", "version INTEGER NOT NULL DEFAULT 1");
  db.exec("CREATE INDEX IF NOT EXISTS oj_config_version_idx ON openjiuwen_configs(version)");
}

export function migrateOpenJiuwenConfig(db: Database.Database): void {
  ensureSchemaMigrations(db);
  if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS openjiuwen_configs (
          id INTEGER PRIMARY KEY CHECK(id=1),
          enabled INTEGER NOT NULL CHECK(enabled IN (0,1)) DEFAULT 0,
          encrypted_key TEXT,
          nonce TEXT,
          auth_tag TEXT,
          auth_base TEXT,
          realm TEXT,
          client_id TEXT,
          gateway TEXT,
          workspace_id TEXT,
          agent_shortcode TEXT,
          contract_shortcode TEXT,
          routes_json TEXT,
          knowledge_id TEXT,
          knowledge_targets_json TEXT,
          memory_repository_id TEXT,
          memory_targets_json TEXT,
          memory_agent_short_code TEXT,
          memory_bridge_url TEXT,
          memory_bridge_token_encrypted TEXT,
          memory_bridge_token_nonce TEXT,
          memory_bridge_token_tag TEXT,
          checks_json TEXT,
          checked_at INTEGER,
          updated_by INTEGER,
          updated_at INTEGER NOT NULL,
          version INTEGER NOT NULL DEFAULT 1
        );
        INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
      `);
    })();
  }
  // 不能只在首次建表时补列：旧库已记账但缺 routes_json 时，配置读取会直接 no such column。
  ensureConfigColumns(db);
}
