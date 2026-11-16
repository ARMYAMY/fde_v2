/**
 * 报价软删除迁移的回滚入口（通常只在回滚演练 / 紧急回退时使用）。
 *
 *   DATABASE_PATH=<db> pnpm exec tsx db/rollback-quote-delete.ts
 *
 * 只删 deleted_at / deleted_by / deleted_from_status 三列与索引、清迁移标记；
 * 报价行、修订版本、金额和审计记录都不动。
 */
import Database from "better-sqlite3";
import path from "node:path";
import { QUOTE_DELETE_MIGRATION, rollbackQuoteDeleteSchema } from "./quote-delete-schema";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);
try {
  const result = rollbackQuoteDeleteSchema(db);
  console.log(JSON.stringify({ status: "ok", database: DB_PATH, migration: QUOTE_DELETE_MIGRATION, ...result }));
} finally {
  db.close();
}
