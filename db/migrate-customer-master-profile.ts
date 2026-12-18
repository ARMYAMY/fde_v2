/** Add the customer master profile table to an existing database, without rewriting business data. */
import Database from "better-sqlite3";

const databasePath = process.env.DATABASE_PATH;
if (!databasePath) throw Error("DATABASE_PATH is required");
const db = new Database(databasePath, { fileMustExist: true });
try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    for (const table of ["customer_groups", "stages", "users"]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
        throw Error(`Missing customer profile dependency: ${table}`);
      }
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS customer_master_profiles (
        customer_group_id INTEGER PRIMARY KEY NOT NULL REFERENCES customer_groups(id),
        industry TEXT,
        focus_stage_id INTEGER REFERENCES stages(id),
        initial_follower_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);
    if (db.pragma("quick_check", { simple: true }) !== "ok" ||
      (db.pragma("foreign_key_check(customer_master_profiles)") as unknown[]).length) {
      throw Error("Customer master profile migration integrity check failed");
    }
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)")
      .run("20261203_customer_master_profiles_v1");
  }).immediate();
  console.log("Customer master profiles migration complete");
} finally {
  db.close();
}
