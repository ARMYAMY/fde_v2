/**
 * openJiuwen Agent 目录缓存：名称/描述/状态/网页渠道短码，来自 Agent 中台。
 * 只作展示与路由绑定缓存，不存提示词、模型密钥或会话内容；运行时幂等迁移。
 */
import type Database from "better-sqlite3";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261118_openjiuwen_agents_v1";

export const openJiuwenAgents = sqliteTable(
  "openjiuwen_agents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    workspaceId: text("workspace_id").notNull(),
    /** 平台 agent_id（跨同步稳定）。 */
    agentId: text("agent_id").notNull().unique(),
    /** 平台名称，设置页直接展示，不再用本地别名。 */
    name: text("name").notNull(),
    description: text("description"),
    /** published / draft / 其他平台状态原样缓存。 */
    status: text("status"),
    creator: text("creator"),
    /** 平台 update_time（毫秒）。 */
    updateTimeMs: integer("update_time_ms"),
    /** 当前可用网页渠道短码；空 = 尚未发布渠道。 */
    shortCode: text("short_code"),
    channelStatus: text("channel_status"),
    channelType: text("channel_type"),
    /** 最近一次从 Agent 中台同步的时间（毫秒）。 */
    syncedAtMs: integer("synced_at_ms").notNull(),
  },
  table => [index("oj_agents_workspace_idx").on(table.workspaceId)],
);

export function migrateOpenJiuwenAgents(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS openjiuwen_agents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        status TEXT,
        creator TEXT,
        update_time_ms INTEGER,
        short_code TEXT,
        channel_status TEXT,
        channel_type TEXT,
        synced_at_ms INTEGER NOT NULL,
        UNIQUE(agent_id)
      );
      CREATE INDEX IF NOT EXISTS oj_agents_workspace_idx ON openjiuwen_agents(workspace_id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
