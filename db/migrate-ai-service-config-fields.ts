import "dotenv/config";
import Database from "better-sqlite3";

const db = new Database(process.env.DATABASE_PATH || "fde_training.db");
try {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS ai_service_configs (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      encrypted_key TEXT, nonce TEXT, auth_tag TEXT, version INTEGER NOT NULL,
      checks_json TEXT, checked_at INTEGER, updated_by INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`);
    const columns = db
      .prepare("PRAGMA table_info(ai_service_configs)")
      .all()
      .map((row) => (row as { name: string }).name);
    if (!columns.includes("base_url"))
      db.exec("ALTER TABLE ai_service_configs ADD COLUMN base_url TEXT");
    if (!columns.includes("model"))
      db.exec("ALTER TABLE ai_service_configs ADD COLUMN model TEXT");
  })();
  console.log("AI service config fields migration complete");
} finally {
  db.close();
}
