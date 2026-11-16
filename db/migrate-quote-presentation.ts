/** 报价格式定制：为报价增加对外呈现字段，幂等迁移。 */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);
try {
  db.transaction(() => {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    const columns = db.prepare("PRAGMA table_info(quotes)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "presentation_json")) {
      db.exec("ALTER TABLE quotes ADD COLUMN presentation_json TEXT");
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261113_quote_presentation_v1')");
  })();
} finally {
  db.close();
}
console.log(`[migrate-quote-presentation] applied 20261113_quote_presentation_v1 to ${DB_PATH}`);
