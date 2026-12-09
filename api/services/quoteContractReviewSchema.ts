/**
 * 合同 AI 审查结果共享表：每个用户对每份合同保留一条最新整份审查结果，
 * 合同页读取时把所有用户的结果合并成批注 feed。迁移幂等，随合同服务懒执行。
 */
import type Database from "better-sqlite3";
import { managedQuoteSchemaReady } from "@db/managed-schema";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const MIGRATION_ID = "20261120_quote_contract_ai_reviews_v1";

export const quoteContractAiReviews = sqliteTable(
  "quote_contract_ai_reviews",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    contractId: integer("contract_id").notNull(),
    userId: integer("user_id").notNull(),
    authorName: text("author_name").notNull(),
    revisionNo: integer("revision_no").notNull(),
    editToken: text("edit_token").notNull(),
    source: text("source").notNull(),
    resultJson: text("result_json").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  table => [
    uniqueIndex("uq_quote_contract_ai_reviews_contract_user").on(table.contractId, table.userId),
    index("idx_quote_contract_ai_reviews_contract").on(table.contractId, table.updatedAt),
  ],
);

export function migrateQuoteContractAiReviews(db: Database.Database) {
  if (managedQuoteSchemaReady(db)) return;
  const hasMigrations = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (hasMigrations && db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS quote_contract_ai_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_id INTEGER NOT NULL REFERENCES quote_contracts(id),
        user_id INTEGER NOT NULL REFERENCES users(id),
        author_name TEXT NOT NULL,
        revision_no INTEGER NOT NULL,
        edit_token TEXT NOT NULL,
        source TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_quote_contract_ai_reviews_contract_user
        ON quote_contract_ai_reviews(contract_id, user_id);
      CREATE INDEX IF NOT EXISTS idx_quote_contract_ai_reviews_contract
        ON quote_contract_ai_reviews(contract_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
