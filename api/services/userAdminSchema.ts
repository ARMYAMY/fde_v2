import type Database from "better-sqlite3";

export const USER_ADMIN_INDEXES_MIGRATION = "20261120_user_admin_perf_indexes_v1";

export function migrateUserAdminSchema(db: Database.Database): void {
  const hasMigrations = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (hasMigrations && db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(USER_ADMIN_INDEXES_MIGRATION)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE INDEX IF NOT EXISTS idx_login_logs_perf ON login_logs(success, user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${USER_ADMIN_INDEXES_MIGRATION}');
    `);
  })();
}
