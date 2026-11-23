import "dotenv/config";
import Database from "better-sqlite3";

const db = new Database(process.env.DATABASE_PATH || "fde_training.db");
try {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS ai_service_configs (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      encrypted_key TEXT, nonce TEXT, auth_tag TEXT, base_url TEXT, model TEXT,
      thinking_enabled INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL,
      checks_json TEXT, checked_at INTEGER, updated_by INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`);
    const columns = db
      .prepare("PRAGMA table_info(ai_service_configs)")
      .all()
      .map((row) => (row as { name: string }).name);
    if (!columns.includes("thinking_enabled"))
      db.exec(
        "ALTER TABLE ai_service_configs ADD COLUMN thinking_enabled INTEGER NOT NULL DEFAULT 1"
      );
  })();
  console.log("AI thinking switch migration complete");
} finally {
  db.close();
}
