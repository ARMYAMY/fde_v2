/**
 * openJiuwen 工作流目录缓存：与 Agent 目录同构（名称/状态/网页渠道短码）。
 * 只作展示与路由绑定缓存；运行时幂等迁移。
 */
import type Database from "better-sqlite3";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261119_openjiuwen_workflows_v1";

export const openJiuwenWorkflows = sqliteTable(
  "openjiuwen_workflows",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    workspaceId: text("workspace_id").notNull(),
    /** 平台 workflow_id（跨同步稳定）。 */
    workflowId: text("workflow_id").notNull().unique(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status"),
    creator: text("creator"),
    updateTimeMs: integer("update_time_ms"),
    /** 当前可用网页渠道短码；空 = 尚未发布渠道。 */
    shortCode: text("short_code"),
    channelStatus: text("channel_status"),
    channelType: text("channel_type"),
    syncedAtMs: integer("synced_at_ms").notNull(),
  },
  table => [index("oj_workflows_workspace_idx").on(table.workspaceId)],
);

export function migrateOpenJiuwenWorkflows(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS openjiuwen_workflows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        status TEXT,
        creator TEXT,
        update_time_ms INTEGER,
        short_code TEXT,
        channel_status TEXT,
        channel_type TEXT,
        synced_at_ms INTEGER NOT NULL,
        UNIQUE(workflow_id)
      );
      CREATE INDEX IF NOT EXISTS oj_workflows_workspace_idx ON openjiuwen_workflows(workspace_id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
