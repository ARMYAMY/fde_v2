/** Agent 访问令牌迁移：个人 PAT，供 Claude Code / Codex 调用报价 MCP/REST。先运行 db:migrate-quotes。 */
import Database from "better-sqlite3";
import path from "node:path";
import { migrateQuoteAgent } from "./quote-agent-schema";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);
try {
  migrateQuoteAgent(db);
} finally {
  db.close();
}
console.log(`[migrate-quote-agent] applied 20261115_quote_agent_v1 to ${DB_PATH}`);
