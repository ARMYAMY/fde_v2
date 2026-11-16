/** 记忆AI 报价记忆：反馈/成交备注，幂等迁移。先运行 db:migrate-quotes。 */
import Database from "better-sqlite3";
import path from "node:path";
import { migrateQuoteMemory } from "./quote-memory-schema";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);
try {
  migrateQuoteMemory(db);
} finally {
  db.close();
}
console.log(`[migrate-quote-memory] applied 20261113_quote_memory_v1 to ${DB_PATH}`);
