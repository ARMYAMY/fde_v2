import Database from "better-sqlite3";
import path from "node:path";
import { accessRequestSchema } from "./access-request-schema";

const filename = process.env.DATABASE_PATH;
if (!filename || !path.isAbsolute(filename)) throw Error("Set DATABASE_PATH to an existing absolute path");
const db = new Database(filename, { fileMustExist: true });
try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    // A standalone migration must not get ahead of the managed bootstrap ledger.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('fde_bootstrap_state','fde_bootstrap_steps')").get())
      throw Error("Managed database: use bootstrap upgrade");
    if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='id'").get())
      throw Error("Run the users migration first");
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    // Repeated legacy migrations must still check each existing definition.
    for (const statement of accessRequestSchema.split(";").map(sql => sql.trim()).filter(Boolean)) {
      const name = /^CREATE (?:UNIQUE )?(?:TABLE|INDEX) (\w+)/.exec(statement)![1];
      const existing = db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name) as { sql: string } | undefined;
      if (!existing) db.exec(statement);
      else if (existing.sql !== statement) throw Error("Incompatible schema object: " + name);
    }
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run("20261207_access_requests_v1");
  }).immediate();
} finally {
  db.close();
}
