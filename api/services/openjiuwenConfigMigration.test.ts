import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATION_ID, migrateOpenJiuwenConfig } from "../../db/openjiuwen-config-schema";

/** 运行时迁移必须自举 schema_migrations，并给旧库补 routes_json，否则配置读取会 no such column。 */
describe("openJiuwen config runtime migration", () => {
  it("bootstraps schema_migrations and creates routes_json on an empty database", () => {
    const db = new Database(":memory:");
    migrateOpenJiuwenConfig(db);
    const columns = (db.pragma("table_info(openjiuwen_configs)") as Array<{ name: string }>).map(column => column.name);
    expect(columns).toContain("routes_json");
    expect(columns).toContain("knowledge_targets_json");
    expect(columns).toContain("memory_targets_json");
    expect(db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID)).toBeTruthy();
    db.close();
  });

  it("adds routes_json to a table migrated by an older version", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    db.exec(`
      CREATE TABLE openjiuwen_configs (
        id INTEGER PRIMARY KEY CHECK(id=1),
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)) DEFAULT 0,
        encrypted_key TEXT,
        nonce TEXT,
        auth_tag TEXT,
        auth_base TEXT,
        realm TEXT,
        client_id TEXT,
        gateway TEXT,
        workspace_id TEXT,
        agent_shortcode TEXT,
        contract_shortcode TEXT,
        checks_json TEXT,
        checked_at INTEGER,
        updated_by INTEGER,
        updated_at INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      )
    `);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)").run(MIGRATION_ID);
    migrateOpenJiuwenConfig(db);
    const columns = (db.pragma("table_info(openjiuwen_configs)") as Array<{ name: string }>).map(column => column.name);
    expect(columns).toContain("routes_json");
    expect(columns).toContain("knowledge_targets_json");
    expect(columns).toContain("memory_targets_json");
    db.close();
  });
});
