/**
 * #64 新建成员后再次编辑报错：部署库若停留在旧 fde_staff_projects 结构（只有 role），
 * getById 会报 "no such column: role_in_project"，表现为成员详情/编辑打不开。
 * 本用例先在旧结构下复现真实错误，再验证启动自愈迁移后 create → getById → update 成功且字段落库。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { appRouter } from "../router";
import { getSqliteClient } from "../queries/connection";
import { migrateStaffSchema, STAFF_SCHEMA_MIGRATION } from "../services/staffSchema";

const sqlite = getSqliteClient();
const legacyError: { message: string } = { message: "" };

beforeAll(async () => {
  sqlite.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
    CREATE TABLE fde_staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '初级FDE',
      expertise TEXT DEFAULT '[]',
      status TEXT NOT NULL DEFAULT '在岗',
      phone TEXT,
      email TEXT,
      entry_date TEXT,
      remark TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE fde_staff_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      staff_id INTEGER NOT NULL,
      role TEXT,
      status TEXT DEFAULT '进行中',
      start_date TEXT,
      end_date TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO customers (id, name) VALUES (1, '旧结构客户');
    INSERT INTO fde_staff (id, name, role, expertise, status, created_at, updated_at)
      VALUES (1, '旧库成员', '初级FDE', '[]', '在岗', unixepoch(), unixepoch());
    INSERT INTO fde_staff_projects (id, customer_id, staff_id, role, status, start_date, created_at)
      VALUES (1, 1, 1, '主负责', '进行中', '2026-01-01', unixepoch());
  `);

  // 迁移前真实复现：查询项目分配时引用 role_in_project，旧库缺少该列。
  const caller = adminCaller();
  try {
    await caller.staff.getById({ id: 1 });
    throw new Error("旧结构下 getById 意外成功，迁移复现前提不成立");
  } catch (error) {
    legacyError.message = (error as Error).message;
  }

  // 模拟连接初始化/启动时的自愈迁移。
  migrateStaffSchema(sqlite);
});

function adminCaller() {
  return appRouter.createCaller({
    user: { id: 101, username: "staff-update-admin", displayName: null, role: "admin" },
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

describe("#64 旧 staff_projects 结构复现与迁移后编辑回归", () => {
  it("旧结构下 getById 报缺列（复现证据）", () => {
    expect(legacyError.message).toMatch(/no such column: (fde_staff_projects\.)?role_in_project/);
  });

  it("启动自愈迁移补齐缺列并回填旧 role 数据", () => {
    expect(
      sqlite.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(STAFF_SCHEMA_MIGRATION)
    ).toBeTruthy();

    const columns = (sqlite.pragma("table_info(fde_staff_projects)") as { name: string }[]).map(column => column.name);
    expect(columns).toEqual(expect.arrayContaining(["role_in_project", "project_content"]));

    // 再跑一次保持幂等，不重复加列、不覆盖已有数据。
    migrateStaffSchema(sqlite);
    const row = sqlite
      .prepare("SELECT role, role_in_project FROM fde_staff_projects WHERE id = 1")
      .get() as { role: string; role_in_project: string };
    expect(row.role_in_project).toBe("主负责");
  });

  it("迁移后按前端 payload 新建、打开详情、再次编辑均成功且字段落库", async () => {
    const caller = adminCaller();

    // 与 StaffList.handleAdd 一致的 payload
    const created = await caller.staff.create({
      name: "新建成员",
      role: "初级FDE",
      expertise: ["售前支持", "交付实施"],
      status: "在岗",
      phone: "",
      email: "",
      entryDate: "2026-11-23",
      remark: "新建备注",
    });
    expect(created.success).toBe(true);

    const detail = await caller.staff.getById({ id: created.id });
    expect(detail).toMatchObject({
      name: "新建成员",
      role: "初级FDE",
      status: "在岗",
      entryDate: "2026-11-23",
      remark: "新建备注",
    });
    expect(detail?.expertise).toEqual(["售前支持", "交付实施"]);
    expect(detail?.projects).toEqual([]);

    // 与 StaffDetail.handleUpdate 一致的 payload
    await caller.staff.update({
      id: created.id,
      name: "新建成员-已编辑",
      role: "资深FDE",
      expertise: ["云平台交付"],
      status: "休假",
      phone: "13800000000",
      email: "staff@fixture.invalid",
      entryDate: "2026-12-01",
      remark: "编辑后备注",
    });

    const edited = await caller.staff.getById({ id: created.id });
    expect(edited).toMatchObject({
      name: "新建成员-已编辑",
      role: "资深FDE",
      status: "休假",
      phone: "13800000000",
      email: "staff@fixture.invalid",
      entryDate: "2026-12-01",
      remark: "编辑后备注",
    });
    expect(edited?.expertise).toEqual(["云平台交付"]);
    expect(edited?.updatedAt).toBeInstanceOf(Date);

    // 旧分配记录在迁移后可正常读取。
    const legacy = await caller.staff.getById({ id: 1 });
    expect(legacy?.projects[0].roleInProject).toBe("主负责");
  });
});

afterAll(() => {
  sqlite.close();
});
