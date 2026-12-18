/**
 * 合同初稿持久化：新增表通过 schema_migrations 幂等创建，
 * 与 quote_confirmation_docs 的运行时迁移方式一致（部署无需额外执行脚本）。
 */
import type Database from "better-sqlite3";
import { managedQuoteSchemaReady } from "@db/managed-schema";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ContractContent } from "@contracts/quoteContract";

export const MIGRATION_ID = "20261116_quote_contract_v1";
const SNAPSHOT_MIGRATION = "20261117_contract_signed_snapshot_v1";

export function migrateSignedContractSnapshots(db: Database.Database) {
  if (managedQuoteSchemaReady(db)) return;
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(SNAPSHOT_MIGRATION)) return;
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS quote_contract_signed_snapshots (
      contract_id INTEGER PRIMARY KEY REFERENCES quote_contracts(id),
      document_json TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(SNAPSHOT_MIGRATION);
  })();
}

export function migrateFinalizedContractSnapshots(db: Database.Database) {
  if (managedQuoteSchemaReady(db)) return;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='quote_contract_finalized_snapshots'").get()) return;
  db.exec(`CREATE TABLE IF NOT EXISTS quote_contract_finalized_snapshots (
    contract_id INTEGER PRIMARY KEY REFERENCES quote_contracts(id),
    document_json TEXT NOT NULL
  ); INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261118_contract_finalized_snapshot_v1');`);
}

export const quoteContracts = sqliteTable(
  "quote_contracts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    contractNo: text("contract_no").notNull().unique(),
    quoteId: integer("quote_id").notNull(),
    quoteNo: text("quote_no").notNull(),
    revisionNo: integer("revision_no").notNull().default(0),
    title: text("title").notNull(),
    customerName: text("customer_name").notNull(),
    /** 主数据关联预留：指向 customer_groups.id；主数据任务落地后回填，避免第三孤岛。 */
    customerGroupId: integer("customer_group_id"),
    status: text("status").notNull().default("draft"),
    statusNote: text("status_note"),
    /** 可编辑正文快照；定稿与签署时分别保存完整文档快照。 */
    contentJson: text("content_json", { mode: "json" }).$type<ContractContent>().notNull(),
    createdBy: integer("created_by").notNull(),
    updatedBy: integer("updated_by"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  table => [
    index("idx_quote_contracts_quote").on(table.quoteId, table.id),
    index("idx_quote_contracts_status").on(table.status, table.id),
  ],
);

export function migrateQuoteContractSchema(db: Database.Database) {
  if (managedQuoteSchemaReady(db)) return;
  const hasMigrations = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (hasMigrations && db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_contracts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_no TEXT NOT NULL UNIQUE,
        quote_id INTEGER NOT NULL,
        quote_no TEXT NOT NULL,
        revision_no INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_group_id INTEGER,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','finalized','signed','void')),
        status_note TEXT,
        content_json TEXT NOT NULL,
        created_by INTEGER NOT NULL,
        updated_by INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quote_contracts_quote ON quote_contracts(quote_id, id);
      CREATE INDEX IF NOT EXISTS idx_quote_contracts_status ON quote_contracts(status, id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
    `);
  })();
}
