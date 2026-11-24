/**
 * #44 人员资源库权限回归：staff / staffProject 全部读写接口仅管理员可调用，
 * 普通成员直接调用应返回 FORBIDDEN；管理员路径保持可用。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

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
import { getDb, getSqliteClient } from "../queries/connection";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT staff_access_test"));
afterEach(() => {
  sqlite.exec("ROLLBACK TO staff_access_test; RELEASE staff_access_test");
});
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
  return db
    .insert(schema.users)
    .values({ username, passwordHash: "fixture-no-login", displayName: username, role, status: "approved" })
    .returning()
    .get();
}

function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

async function expectForbidden(call: Promise<unknown>) {
  await expect(call).rejects.toMatchObject({ code: "FORBIDDEN" });
}

describe("#44 staff 接口仅管理员可用", () => {
  it("普通成员调用 staff 读写接口全部 FORBIDDEN", async () => {
    const member = createUser("user", "staff-member");
    const caller = callerFor(member);

    await expectForbidden(caller.staff.list());
    await expectForbidden(caller.staff.getById({ id: 1 }));
    await expectForbidden(caller.staff.create({ name: "成员不能建人" }));
    await expectForbidden(caller.staff.update({ id: 1, name: "成员不能改名" }));
    await expectForbidden(caller.staff.delete({ id: 1 }));
  });

  it("普通成员调用 staffProject 读写接口全部 FORBIDDEN", async () => {
    const member = createUser("user", "staff-project-member");
    const caller = callerFor(member);

    await expectForbidden(caller.staffProject.assign({ staffId: 1, customerId: 1 }));
    await expectForbidden(caller.staffProject.update({ id: 1, status: "已完成" }));
    await expectForbidden(caller.staffProject.remove({ id: 1 }));
    await expectForbidden(caller.staffProject.listByStaff({ staffId: 1 }));
    await expectForbidden(caller.staffProject.listByCustomer({ customerId: 1 }));
  });

  it("管理员可完成 staff 与项目分配全流程", async () => {
    const admin = createUser("admin", "staff-admin");
    const caller = callerFor(admin);

    const customer = db
      .insert(schema.customers)
      .values({ slug: "staff-access-fixture", name: "权限回归客户", data: {} })
      .returning()
      .get();

    const created = await caller.staff.create({
      name: "权限回归成员",
      role: "初级FDE",
      expertise: ["交付"],
      status: "在岗",
      phone: "13800000000",
      email: "staff@fixture.invalid",
      entryDate: "2026-11-23",
      remark: "access fixture",
    });
    expect(created.success).toBe(true);

    const detail = await caller.staff.getById({ id: created.id });
    expect(detail?.name).toBe("权限回归成员");

    const assignment = await caller.staffProject.assign({
      staffId: created.id,
      customerId: customer.id,
      roleInProject: "主负责",
      projectContent: "权限回归项目",
    });
    expect(assignment.success).toBe(true);

    const byStaff = await caller.staffProject.listByStaff({ staffId: created.id });
    expect(byStaff).toHaveLength(1);
    expect(byStaff[0].customerName).toBe("权限回归客户");

    const byCustomer = await caller.staffProject.listByCustomer({ customerId: customer.id });
    expect(byCustomer[0].staffName).toBe("权限回归成员");

    await caller.staffProject.update({ id: assignment.id, status: "已完成" });
    const afterUpdate = await caller.staffProject.listByStaff({ staffId: created.id });
    expect(afterUpdate[0].status).toBe("已完成");

    await caller.staffProject.remove({ id: assignment.id });
    const afterRemove = await caller.staffProject.listByStaff({ staffId: created.id });
    expect(afterRemove).toHaveLength(0);

    await caller.staff.update({ id: created.id, name: "权限回归成员-改", status: "休假" });
    const updated = await caller.staff.getById({ id: created.id });
    expect(updated?.name).toBe("权限回归成员-改");
    expect(updated?.status).toBe("休假");

    await caller.staff.delete({ id: created.id });
    expect(await caller.staff.getById({ id: created.id })).toBeNull();
  });
});
