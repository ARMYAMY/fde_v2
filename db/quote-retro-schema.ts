import type Database from "better-sqlite3";

export const QUOTE_RETRO_MIGRATION = "20261115_quote_learning_v2";

const RETRO_SAMPLES_COLUMNS = new Set([
  "id", "project", "quoted_days", "actual_days", "note", "created_by", "created_at",
  "quote_id", "revision_no", "baseline_source", "uncalibrated_days", "applied_boost",
  "calibration_version", "profile_key", "estimate_id", "snapshot_hash", "baseline_note",
  "confirmed_at", "confirmed_by",
]);
const RETRO_TABLES = ["quote_retro_samples", "quote_builder_estimates", "quote_calibration_profiles", "quote_settings"];

/** Detects schema drift (e.g. the SQLite file got rolled back to an old backup after migrations ran in-process). */
export function retroSchemaCurrent(db: Database.Database): boolean {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
  if (!RETRO_TABLES.every(table => tables.has(table))) return false;
  const columns = new Set((db.prepare("PRAGMA table_info(quote_retro_samples)").all() as Array<{ name: string }>).map(column => column.name));
  return [...RETRO_SAMPLES_COLUMNS].every(column => columns.has(column));
}

/** Apply after migrate-quotes. Existing samples retain an explicitly unknown legacy baseline. */
export function migrateQuoteRetro(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_retro_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL CHECK(length(trim(project)) BETWEEN 1 AND 200),
        quoted_days REAL NOT NULL CHECK(quoted_days >= 0.5),
        actual_days REAL NOT NULL CHECK(actual_days >= 0.5),
        note TEXT CHECK(note IS NULL OR length(note) <= 500),
        created_by INTEGER NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_quote_retro_created ON quote_retro_samples(created_at DESC);
      CREATE TABLE IF NOT EXISTS quote_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE TABLE IF NOT EXISTS quote_builder_estimates (
        id TEXT PRIMARY KEY,
        estimator_version TEXT NOT NULL,
        requirement_hash TEXT NOT NULL,
        profile_key TEXT,
        uncalibrated_days REAL NOT NULL CHECK(uncalibrated_days >= 0),
        adjusted_days REAL NOT NULL CHECK(adjusted_days >= 0),
        applied_boost REAL NOT NULL CHECK(applied_boost BETWEEN 0.8 AND 2),
        calibration_version TEXT,
        adjusted_fingerprint TEXT NOT NULL,
        baseline_items_json TEXT NOT NULL,
        calibration_json TEXT NOT NULL,
        memory_refs_json TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        created_by INTEGER REFERENCES users(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_quote_builder_estimate_fingerprint ON quote_builder_estimates(adjusted_fingerprint, created_at DESC);
      CREATE TABLE IF NOT EXISTS quote_calibration_profiles (
        profile_key TEXT PRIMARY KEY,
        algorithm_version TEXT NOT NULL,
        version TEXT NOT NULL,
        data_hash TEXT NOT NULL,
        boost REAL NOT NULL CHECK(boost BETWEEN 0.8 AND 2),
        sample_count INTEGER NOT NULL CHECK(sample_count >= 0),
        ready INTEGER NOT NULL CHECK(ready IN (0, 1)),
        stats_json TEXT NOT NULL,
        updated_by INTEGER NOT NULL REFERENCES users(id),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);
    const columns = new Set((db.prepare("PRAGMA table_info(quote_retro_samples)").all() as Array<{ name: string }>).map(column => column.name));
    const additions: Record<string, string> = {
      quote_id: "INTEGER REFERENCES quotes(id)",
      revision_no: "INTEGER CHECK(revision_no IS NULL OR revision_no >= 0)",
      baseline_source: "TEXT NOT NULL DEFAULT 'legacy_unknown' CHECK(baseline_source IN ('legacy_unknown', 'builder_snapshot', 'manual'))",
      uncalibrated_days: "REAL CHECK(uncalibrated_days IS NULL OR uncalibrated_days > 0)",
      applied_boost: "REAL CHECK(applied_boost IS NULL OR applied_boost > 0)",
      calibration_version: "TEXT",
      profile_key: "TEXT",
      estimate_id: "TEXT REFERENCES quote_builder_estimates(id)",
      snapshot_hash: "TEXT",
      baseline_note: "TEXT",
      confirmed_at: "INTEGER",
      confirmed_by: "INTEGER REFERENCES users(id)",
    };
    for (const [name, definition] of Object.entries(additions)) {
      if (!columns.has(name)) db.exec(`ALTER TABLE quote_retro_samples ADD COLUMN ${name} ${definition}`);
    }
    // One completed delivery contributes at most once, even if it has many quote revisions.
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_retro_independent_quote ON quote_retro_samples(quote_id) WHERE quote_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_quote_retro_learning ON quote_retro_samples(profile_key, confirmed_at, quote_id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261114_quote_retro_v1');
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${QUOTE_RETRO_MIGRATION}');
    `);
    // Never backfill uncalibrated_days from quoted_days or reuse the old unaudited global boost.
  })();
}
