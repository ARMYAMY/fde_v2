import type Database from "better-sqlite3";

export const GITHUB_OAUTH_SCHEMA_MIGRATION = "20261120_users_github_oauth_v1";
export const USERS_REAL_NAME_SOURCE_MIGRATION = "20261120_users_real_name_source_v1";

export function migrateGithubOAuthSchema(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);

    const cols = db.pragma("table_info(users)") as { name: string }[];
    const colNames = new Set(cols.map(c => c.name));

    if (!colNames.has("github_id")) {
      db.exec("ALTER TABLE users ADD COLUMN github_id TEXT;");
    }
    if (!colNames.has("email")) {
      db.exec("ALTER TABLE users ADD COLUMN email TEXT;");
    }
    if (!colNames.has("avatar_url")) {
      db.exec("ALTER TABLE users ADD COLUMN avatar_url TEXT;");
    }
    if (!colNames.has("updated_at")) {
      db.exec("ALTER TABLE users ADD COLUMN updated_at INTEGER;");
    }
    if (!colNames.has("real_name")) {
      db.exec("ALTER TABLE users ADD COLUMN real_name TEXT;");
    }
    if (!colNames.has("source")) {
      db.exec("ALTER TABLE users ADD COLUMN source TEXT NOT NULL DEFAULT 'local';");
    }

    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_github_id ON users(github_id) WHERE github_id IS NOT NULL;
      
      -- 修复历史毫秒时间戳导致年份溢出为 58856 的问题 (统一转化为 Unix 秒)
      UPDATE users SET created_at = CAST(created_at / 1000 AS INTEGER) WHERE created_at > 100000000000;
      UPDATE users SET updated_at = CAST(updated_at / 1000 AS INTEGER) WHERE updated_at > 100000000000;
      
      -- 规范化用户来源标注
      UPDATE users SET source = 'github' WHERE github_id IS NOT NULL AND (source IS NULL OR source = 'local');
      UPDATE users SET source = 'local' WHERE source IS NULL;

      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${GITHUB_OAUTH_SCHEMA_MIGRATION}');
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${USERS_REAL_NAME_SOURCE_MIGRATION}');
    `);
  })();
}
