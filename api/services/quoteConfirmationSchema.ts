/**
 * 客户确认单持久化：新增表通过 schema_migrations 幂等创建，
 * 与 quote_write_requests 的运行时迁移方式一致（部署无需额外执行脚本）。
 */
import type Database from "better-sqlite3";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ConfirmationItem } from "@contracts/quoteConfirmation";

export const MIGRATION_ID = "20261116_quote_confirmation_v1";

export const quoteConfirmationDocs = sqliteTable("quote_confirmation_docs", {
  quoteId: integer("quote_id").primaryKey(),
  quoteNo: text("quote_no").notNull(),
  revisionNo: integer("revision_no").notNull().default(0),
  itemsJson: text("items_json", { mode: "json" }).$type<ConfirmationItem[]>().notNull(),
  updatedBy: integer("updated_by").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const quoteConfirmationSends = sqliteTable("quote_confirmation_sends", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  quoteId: integer("quote_id").notNull(),
  quoteNo: text("quote_no").notNull(),
  revisionNo: integer("revision_no").notNull().default(0),
  recipientCount: integer("recipient_count").notNull().default(0),
  recipientsJson: text("recipients_json", { mode: "json" }).$type<string[]>().notNull(),
  ccJson: text("cc_json", { mode: "json" }).$type<string[]>().notNull(),
  attachmentKindsJson: text("attachment_kinds_json", { mode: "json" }).$type<string[]>().notNull(),
  status: text("status").notNull(),
  errorText: text("error_text"),
  actorUserId: integer("actor_user_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export function migrateQuoteConfirmationSchema(db: Database.Database) {
  const hasMigrations = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (hasMigrations && db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_confirmation_docs (
        quote_id INTEGER PRIMARY KEY,
        quote_no TEXT NOT NULL,
        revision_no INTEGER NOT NULL DEFAULT 0,
        items_json TEXT NOT NULL,
        updated_by INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS quote_confirmation_sends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quote_id INTEGER NOT NULL,
        quote_no TEXT NOT NULL,
        revision_no INTEGER NOT NULL DEFAULT 0,
        recipient_count INTEGER NOT NULL DEFAULT 0,
        recipients_json TEXT NOT NULL,
        cc_json TEXT NOT NULL,
        attachment_kinds_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('sent', 'failed')),
        error_text TEXT,
        actor_user_id INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quote_confirmation_sends_quote ON quote_confirmation_sends(quote_id, id DESC);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
