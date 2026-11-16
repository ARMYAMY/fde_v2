/** 报价学习闭环：保留旧样本，增加可信复盘、估算快照与分组校准；先运行 db:migrate-quotes。 */
import Database from "better-sqlite3";
import path from "node:path";
import { migrateQuoteRetro, QUOTE_RETRO_MIGRATION } from "./quote-retro-schema";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);
try {
  migrateQuoteRetro(db);
} finally {
  db.close();
}
console.log(`[migrate-quote-retro] applied ${QUOTE_RETRO_MIGRATION} to ${DB_PATH}`);
