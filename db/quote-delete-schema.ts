/**
 * 报价软删除（回收站）schema 迁移：2026-11-17。
 *
 * 只给 quotes 增加三个可空列，不动金额/状态/修订数据：
 *   deleted_at          删除时间（NULL = 未删除）
 *   deleted_by          删除人
 *   deleted_from_status 删除前的业务状态，恢复时原样还原
 *
 * 迁移是可回滚的：rollbackQuoteDeleteSchema() 先删索引再 DROP COLUMN，并清掉迁移标记。
 * 执行前（仅真实文件库，内存库跳过）先 wal_checkpoint(TRUNCATE) 再把主库文件复制成
 * `<db>.pre-20261117_quote_soft_delete_v1.bak`，避免 WAL 里尚未落盘的数据丢失。
 */
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";

export const QUOTE_DELETE_MIGRATION = "20261117_quote_soft_delete_v1";

const DELETED_COLUMNS = ["deleted_at", "deleted_by", "deleted_from_status"] as const;

function tableColumns(db: Database.Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map(row => row.name));
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

/** 旧库回滚后再次启动时会命中这里，因此每次读写入口都先调用一次。 */
export function quoteDeleteSchemaCurrent(db: Database.Database): boolean {
  if (!tableExists(db, "quotes")) return false;
  const columns = tableColumns(db, "quotes");
  return DELETED_COLUMNS.every(column => columns.has(column));
}

/** 迁移前的一致性备份；内存库、只读库或文件缺失时返回 null（无需备份）。 */
function backupBeforeAlter(db: Database.Database): string | null {
  const fileName = (db as unknown as { name?: string }).name;
  if (!fileName || fileName === ":memory:" || fileName.startsWith("file::memory:")) return null;
  const sourcePath = path.resolve(fileName);
  if (!fs.existsSync(sourcePath)) return null;
  // 先把 WAL 刷回主库，再复制主库文件；否则备份会漏掉最近提交的事务。
  db.pragma("wal_checkpoint(TRUNCATE)");
  const backupPath = `${sourcePath}.pre-${QUOTE_DELETE_MIGRATION}.bak`;
  if (fs.existsSync(backupPath) && fs.statSync(backupPath).size > 0) {
    // 已经备份过（例如上次迁移中途失败），保留第一份原始备份，不覆盖。
    return backupPath;
  }
  fs.copyFileSync(sourcePath, backupPath);
  return backupPath;
}

export type QuoteDeleteMigrationResult = {
  applied: boolean;
  backupPath: string | null;
};

export function migrateQuoteDeleteSchema(db: Database.Database): QuoteDeleteMigrationResult {
  if (quoteDeleteSchemaCurrent(db)) return { applied: false, backupPath: null };
  if (!tableExists(db, "quotes") || !tableExists(db, "users")) {
    // quotes 表由 migrate-quotes/drizzle 建表；本迁移只负责增量列。
    return { applied: false, backupPath: null };
  }
  const backupPath = backupBeforeAlter(db);
  db.transaction(() => {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    const columns = tableColumns(db, "quotes");
    if (!columns.has("deleted_at")) db.exec("ALTER TABLE quotes ADD COLUMN deleted_at INTEGER");
    if (!columns.has("deleted_by")) db.exec("ALTER TABLE quotes ADD COLUMN deleted_by INTEGER REFERENCES users(id)");
    if (!columns.has("deleted_from_status")) db.exec("ALTER TABLE quotes ADD COLUMN deleted_from_status TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_quotes_deleted ON quotes(deleted_at, id)");
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(QUOTE_DELETE_MIGRATION);
  })();
  return { applied: true, backupPath };
}

/** 回滚：恢复旧 schema，物理报单数据一条未删（仅丢掉删除标记列）。 */
export function rollbackQuoteDeleteSchema(db: Database.Database): { rolledBack: boolean } {
  if (!tableExists(db, "quotes")) return { rolledBack: false };
  const columns = tableColumns(db, "quotes");
  if (!DELETED_COLUMNS.some(column => columns.has(column))) return { rolledBack: false };
  db.transaction(() => {
    db.exec("DROP INDEX IF EXISTS idx_quotes_deleted");
    for (const column of [...DELETED_COLUMNS].reverse()) {
      if (tableColumns(db, "quotes").has(column)) db.exec(`ALTER TABLE quotes DROP COLUMN ${column}`);
    }
    if (tableExists(db, "schema_migrations")) {
      db.prepare("DELETE FROM schema_migrations WHERE id = ?").run(QUOTE_DELETE_MIGRATION);
    }
  })();
  return { rolledBack: !quoteDeleteSchemaCurrent(db) };
}
