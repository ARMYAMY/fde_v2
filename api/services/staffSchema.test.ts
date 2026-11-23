/**
 * 人员库结构自愈单元测试：覆盖旧 fde_staff（缺 expertise/status/entry_date/remark）
 * 与旧 fde_staff_projects（role 列）的补列、数据回填、幂等与空库安全。
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateStaffSchema, STAFF_SCHEMA_MIGRATION } from "./staffSchema";

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
});

afterEach(() => db.close());

function columnsOf(table: string): string[] {
  return (db.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name);
}

describe("migrateStaffSchema", () => {
  it("补齐旧 fde_staff 缺列并保留既有数据", () => {
    db.exec(`
      CREATE TABLE fde_staff (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        role TEXT DEFAULT 'FDE',
        avatar_url TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
      );
      INSERT INTO fde_staff (id, name, role, email) VALUES (1, '旧员工', 'FDE主管', 'old@fixture.invalid');
    `);

    expect(columnsOf("fde_staff")).not.toContain("expertise");
    migrateStaffSchema(db);

    expect(columnsOf("fde_staff")).toEqual(
      expect.arrayContaining(["expertise", "status", "entry_date", "remark"])
    );
    const row = db.prepare("SELECT name, role, expertise, status FROM fde_staff WHERE id = 1").get();
    expect(row).toEqual({ name: "旧员工", role: "FDE主管", expertise: "[]", status: "在岗" });
    expect(db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(STAFF_SCHEMA_MIGRATION)).toBeTruthy();
  });

  it("补齐旧 fde_staff_projects 缺列并把 role 回填到 role_in_project，重复执行幂等", () => {
    db.exec(`
      CREATE TABLE fde_staff_projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        staff_id INTEGER NOT NULL,
        role TEXT,
        status TEXT DEFAULT '进行中',
        start_date TEXT,
        end_date TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
      );
      INSERT INTO fde_staff_projects (id, customer_id, staff_id, role, status)
        VALUES (1, 1, 1, '主负责', '进行中'), (2, 1, 2, NULL, '进行中');
    `);

    migrateStaffSchema(db);
    expect(columnsOf("fde_staff_projects")).toEqual(
      expect.arrayContaining(["role_in_project", "project_content"])
    );
    const rows = db
      .prepare("SELECT id, role_in_project FROM fde_staff_projects ORDER BY id")
      .all() as { id: number; role_in_project: string }[];
    expect(rows).toEqual([
      { id: 1, role_in_project: "主负责" },
      { id: 2, role_in_project: "协助" },
    ]);

    // 再次执行不重复加列、不把已编辑的 role_in_project 覆盖回旧 role。
    db.prepare("UPDATE fde_staff_projects SET role_in_project = '顾问' WHERE id = 1").run();
    migrateStaffSchema(db);
    expect(
      db.prepare("SELECT role_in_project FROM fde_staff_projects WHERE id = 1").pluck().get()
    ).toBe("顾问");
    expect(
      db.prepare("SELECT count(*) FROM schema_migrations WHERE id = ?").pluck().get(STAFF_SCHEMA_MIGRATION)
    ).toBe(1);
  });

  it("空库不建业务表，只准备 schema_migrations", () => {
    migrateStaffSchema(db);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'fde_staff'").get()).toBeUndefined();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").get()).toBeTruthy();
  });
});
