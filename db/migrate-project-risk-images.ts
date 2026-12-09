import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const source = [path.join(directory, "bootstrap/project-risk-images.sql"),
  path.join(directory, "../bootstrap/project-risk-images.sql")].find(file => fs.existsSync(file));
if (!source) throw Error("Missing reviewed project-risk-images.sql migration");
if (!process.env.DATABASE_PATH) throw Error("Set DATABASE_PATH to the explicitly selected database");
const db = new Database(process.env.DATABASE_PATH, { fileMustExist: true });
try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    if (!(db.pragma("table_info(project_risks)") as unknown[]).length) throw Error("Risk foundation is required");
    const ddl = fs.readFileSync(source, "utf8").replace(/^CREATE TABLE (?!IF NOT EXISTS )/gm, "CREATE TABLE IF NOT EXISTS ")
      .replace(/^CREATE UNIQUE INDEX (?!IF NOT EXISTS )/gm, "CREATE UNIQUE INDEX IF NOT EXISTS ")
      .replace(/^CREATE INDEX (?!IF NOT EXISTS )/gm, "CREATE INDEX IF NOT EXISTS ");
    db.exec(ddl);
    db.prepare("SELECT storage_key, state, lease_until, cleared_at FROM project_risk_images LIMIT 0").all();
    db.prepare("SELECT storage_key, image_id, cleared_at FROM project_risk_image_files LIMIT 0").all();
    if (db.pragma("quick_check", { simple: true }) !== "ok" || (db.pragma("foreign_key_check") as unknown[]).length)
      throw Error("Risk image migration integrity check failed");
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run("20261209_project_risk_images_v1");
  })();
  console.log("Risk image migration complete");
} finally { db.close(); }
