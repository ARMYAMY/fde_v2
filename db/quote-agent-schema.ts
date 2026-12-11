import type Database from "better-sqlite3";
import { managedRuntimeSchemaReady } from "./managed-schema";

/** Agent 访问令牌：FDE 个人 PAT，供 Claude Code / Codex 等本地 Agent 调用报价接口。可重复执行。 */
export function migrateQuoteAgent(db: Database.Database) {
  if (managedRuntimeSchemaReady(db)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_agent_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id),
        name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 60),
        token_hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        token_version INTEGER NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_quote_agent_tokens_user ON quote_agent_tokens(user_id, id DESC);
      CREATE TABLE IF NOT EXISTS quote_agent_simulation_limits (
        user_id INTEGER PRIMARY KEY REFERENCES users(id),
        minute_start INTEGER NOT NULL,
        minute_count INTEGER NOT NULL,
        hour_start INTEGER NOT NULL,
        hour_count INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261115_quote_agent_v1');
    `);
    const columns = db.pragma("table_info(quote_agent_tokens)") as Array<{ name: string }>;
    if (!columns.some(column => column.name === "token_version")) {
      db.exec("ALTER TABLE quote_agent_tokens ADD COLUMN token_version INTEGER");
    }
    // A legacy token has no trustworthy issuance version. Never attach it to today's credentials.
    db.exec(`
      UPDATE quote_agent_tokens SET revoked_at = COALESCE(revoked_at, unixepoch()) WHERE token_version IS NULL;
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261115_quote_agent_credentials_v2');
    `);
  })();
}
