import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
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

beforeEach(() => sqlite.exec("SAVEPOINT milestone_access_test"));
afterEach(() => sqlite.exec("ROLLBACK TO milestone_access_test; RELEASE milestone_access_test"));
afterAll(() => sqlite.close());

type TestUser = {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
};

function createUser(role: "user" | "admin", username: string): TestUser {
  return db
    .insert(schema.users)
    .values({
      username,
      passwordHash: "fixture_hash",
      displayName: username,
      role,
      status: "approved",
      tokenVersion: 0,
    })
    .returning()
    .get();
}

function callerFor(user: TestUser) {
  return appRouter.createCaller({
    user,
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

function createGroup(name: string) {
  return db
    .insert(schema.customerGroups)
    .values({ name, normalizedName: name })
    .returning()
    .get();
}

function createCustomer(opts: {
  slug: string;
  userId: number;
  customerGroupId: number | null;
  visitAt: Date;
}) {
  return db
    .insert(schema.customers)
    .values({
      slug: opts.slug,
      name: opts.slug,
      data: {},
      source: "upload",
      userId: opts.userId,
      createdByName: `user-${opts.userId}`,
      customerGroupId: opts.customerGroupId,
      visitAt: opts.visitAt,
    })
    .returning()
    .get();
}

function createMilestone(opts: {
  customerId: number;
  customerGroupId: number | null;
  title: string;
}) {
  return db
    .insert(schema.milestones)
    .values({
      customerId: opts.customerId,
      customerGroupId: opts.customerGroupId,
      title: opts.title,
      date: "2027-01-01",
      status: "upcoming",
    })
    .returning()
    .get();
}

function seed() {
  const alice = createUser("user", "milestone-alice");
  const bob = createUser("user", "milestone-bob");
  const admin = createUser("admin", "milestone-admin");

  // 共享组：Alice 的拜访最新，是组写权限持有人；Bob 也有自己的较早拜访。
  const sharedGroup = createGroup("里程碑共享组");
  const aliceVisit = createCustomer({
    slug: "shared-alice-latest",
    userId: alice.id,
    customerGroupId: sharedGroup.id,
    visitAt: new Date("2026-11-10T00:00:00Z"),
  });
  const bobVisit = createCustomer({
    slug: "shared-bob-older",
    userId: bob.id,
    customerGroupId: sharedGroup.id,
    visitAt: new Date("2026-11-01T00:00:00Z"),
  });

  // Bob 自己的组：Bob 是最新拜访创建人，拥有组写权限。
  const bobGroup = createGroup("里程碑Bob组");
  const bobGroupVisit = createCustomer({
    slug: "bob-group-latest",
    userId: bob.id,
    customerGroupId: bobGroup.id,
    visitAt: new Date("2026-11-12T00:00:00Z"),
  });

  // 无客户组的存量拜访：只能按拜访创建人判定。
  const soloVisit = createCustomer({
    slug: "solo-alice-visit",
    userId: alice.id,
    customerGroupId: null,
    visitAt: new Date("2026-11-05T00:00:00Z"),
  });

  const sharedMilestone = createMilestone({
    customerId: bobVisit.id,
    customerGroupId: sharedGroup.id,
    title: "共享组里程碑",
  });
  const soloMilestone = createMilestone({
    customerId: soloVisit.id,
    customerGroupId: null,
    title: "无组里程碑",
  });

  return {
    alice,
    bob,
    admin,
    aliceApi: callerFor(alice),
    bobApi: callerFor(bob),
    adminApi: callerFor(admin),
    sharedGroup,
    bobGroup,
    aliceVisit,
    bobVisit,
    bobGroupVisit,
    soloVisit,
    sharedMilestone,
    soloMilestone,
  };
}

type Seed = ReturnType<typeof seed>;

function milestoneRowsByTitle(title: string) {
  return db.select().from(schema.milestones).where(eq(schema.milestones.title, title)).all();
}

describe("milestone write policy", () => {
  it("create 由服务端派生客户组，拒绝跨组写入且组写权限优先于拜访归属", async () => {
    const f: Seed = seed();

    // 客户的拜访属于共享组，不能把节点写进 Bob 的组。
    await expect(
      f.aliceApi.milestone.create({
        customerId: f.bobVisit.id,
        customerGroupId: f.bobGroup.id,
        title: "跨组里程碑",
        date: "2027-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(milestoneRowsByTitle("跨组里程碑")).toHaveLength(0);

    // 管理员同样不能绕过组一致性校验写跨组数据。
    await expect(
      f.adminApi.milestone.create({
        customerId: f.aliceVisit.id,
        customerGroupId: f.bobGroup.id,
        title: "管理员跨组里程碑",
        date: "2027-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(milestoneRowsByTitle("管理员跨组里程碑")).toHaveLength(0);

    // 无客户组的拜访不能被提升为组级节点。
    await expect(
      f.aliceApi.milestone.create({
        customerId: f.soloVisit.id,
        customerGroupId: f.sharedGroup.id,
        title: "无组冒充组级",
        date: "2027-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Bob 拥有自己的拜访，但不是共享组写权限持有人，不能创建组级节点。
    await expect(
      f.bobApi.milestone.create({
        customerId: f.bobVisit.id,
        title: "Bob越权组节点",
        date: "2027-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 组写权限持有人可以在组内任一拜访下创建，客户组由服务端派生。
    await expect(
      f.aliceApi.milestone.create({
        customerId: f.bobVisit.id,
        title: "Alice组级节点",
        date: "2027-01-01",
      })
    ).resolves.toMatchObject({ success: true });
    const created = milestoneRowsByTitle("Alice组级节点")[0];
    expect(created.customerGroupId).toBe(f.sharedGroup.id);
    expect(created.customerId).toBe(f.bobVisit.id);

    // Bob 在自己负责的组里可以创建。
    await expect(
      f.bobApi.milestone.create({
        customerId: f.bobGroupVisit.id,
        customerGroupId: f.bobGroup.id,
        title: "Bob自己的组节点",
        date: "2027-01-01",
      })
    ).resolves.toMatchObject({ success: true });
  });

  it("importTemplate 同样校验组归属并按组写权限收口", async () => {
    const f: Seed = seed();

    // 拜访属于共享组，却声称导入到 Bob 的组。
    await expect(
      f.bobApi.milestone.importTemplate({
        customerId: f.bobVisit.id,
        customerGroupId: f.bobGroup.id,
        startDate: "2099-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 无组拜访不能导入组级模板。
    await expect(
      f.aliceApi.milestone.importTemplate({
        customerId: f.soloVisit.id,
        customerGroupId: f.sharedGroup.id,
        startDate: "2099-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 管理员同样受组一致性约束。
    await expect(
      f.adminApi.milestone.importTemplate({
        customerId: f.aliceVisit.id,
        customerGroupId: f.bobGroup.id,
        startDate: "2099-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 只凭拜访归属不足以导入组级模板。
    await expect(
      f.bobApi.milestone.importTemplate({
        customerId: f.bobVisit.id,
        startDate: "2099-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 组写权限持有人可以导入，落库客户组由服务端派生。
    await expect(
      f.aliceApi.milestone.importTemplate({
        customerId: f.bobVisit.id,
        customerGroupId: f.sharedGroup.id,
        startDate: "2099-01-01",
      })
    ).resolves.toMatchObject({ success: true, created: 5 });
    const imported = db
      .select()
      .from(schema.milestones)
      .where(eq(schema.milestones.customerGroupId, f.sharedGroup.id))
      .all()
      .filter(row => row.note === "POC 标准流程模板");
    expect(imported).toHaveLength(5);
    expect(imported.every(row => row.customerId === f.bobVisit.id)).toBe(true);

    // 无组拜访仍走拜访归属：Alice 可以导入，Bob 不可以。
    await expect(
      f.aliceApi.milestone.importTemplate({
        customerId: f.soloVisit.id,
        startDate: "2099-01-01",
      })
    ).resolves.toMatchObject({ success: true, created: 5 });
    await expect(
      f.bobApi.milestone.importTemplate({
        customerId: f.soloVisit.id,
        startDate: "2099-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("组级里程碑完成/修改/删除只允许组写权限持有人与管理员", async () => {
    const f: Seed = seed();

    await expect(
      f.bobApi.milestone.toggleStatus({ id: f.sharedMilestone.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.bobApi.milestone.update({ id: f.sharedMilestone.id, status: "done" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.bobApi.milestone.delete({ id: f.sharedMilestone.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      db.select().from(schema.milestones).where(eq(schema.milestones.id, f.sharedMilestone.id)).get()
    ).toBeTruthy();

    await expect(
      f.aliceApi.milestone.toggleStatus({ id: f.sharedMilestone.id })
    ).resolves.toMatchObject({ success: true, status: "done" });
    await expect(
      f.aliceApi.milestone.delete({ id: f.sharedMilestone.id })
    ).resolves.toMatchObject({ success: true });
    expect(
      db.select().from(schema.milestones).where(eq(schema.milestones.id, f.sharedMilestone.id)).get()
    ).toBeUndefined();

    const adminMilestone = createMilestone({
      customerId: f.bobVisit.id,
      customerGroupId: f.sharedGroup.id,
      title: "管理员操作组节点",
    });
    await expect(
      f.adminApi.milestone.toggleStatus({ id: adminMilestone.id })
    ).resolves.toMatchObject({ success: true, status: "done" });
    await expect(
      f.adminApi.milestone.delete({ id: adminMilestone.id })
    ).resolves.toMatchObject({ success: true });
  });

  it("Bob 选中自己的拜访时，组级里程碑列表为只读且不显示可写按钮", async () => {
    const f: Seed = seed();

    const aliceList = await f.aliceApi.milestone.listByCustomer({ customerGroupId: f.sharedGroup.id });
    const aliceRow = aliceList.find(row => row.id === f.sharedMilestone.id);
    expect(aliceRow?.canWrite).toBe(true);

    const bobGroupList = await f.bobApi.milestone.listByCustomer({ customerGroupId: f.sharedGroup.id });
    const bobRowByGroup = bobGroupList.find(row => row.id === f.sharedMilestone.id);
    expect(bobRowByGroup?.canWrite).toBe(false);

    // Bob 按 customerId（自己的拜访）查询组级里程碑，仍应按组权限只读。
    const bobVisitList = await f.bobApi.milestone.listByCustomer({ customerId: f.bobVisit.id });
    const bobRowByVisit = bobVisitList.find(row => row.id === f.sharedMilestone.id);
    expect(bobRowByVisit?.canWrite).toBe(false);

    const aliceByVisit = await f.aliceApi.milestone.listByCustomer({ customerId: f.bobVisit.id });
    expect(aliceByVisit.find(row => row.id === f.sharedMilestone.id)?.canWrite).toBe(true);

    const adminList = await f.adminApi.milestone.listByCustomer({ customerGroupId: f.sharedGroup.id });
    expect(adminList.find(row => row.id === f.sharedMilestone.id)?.canWrite).toBe(true);

    // 同一场景下写操作也被拒绝，证明 UI 只读与服务端一致。
    await expect(
      f.bobApi.milestone.toggleStatus({ id: f.sharedMilestone.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("无客户组的里程碑仍按拜访创建人判定", async () => {
    const f: Seed = seed();

    const aliceList = await f.aliceApi.milestone.listByCustomer({ customerId: f.soloVisit.id });
    expect(aliceList.find(row => row.id === f.soloMilestone.id)?.canWrite).toBe(true);
    const bobList = await f.bobApi.milestone.listByCustomer({ customerId: f.soloVisit.id });
    expect(bobList.find(row => row.id === f.soloMilestone.id)?.canWrite).toBe(false);

    await expect(
      f.bobApi.milestone.update({ id: f.soloMilestone.id, status: "done" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.bobApi.milestone.toggleStatus({ id: f.soloMilestone.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.bobApi.milestone.delete({ id: f.soloMilestone.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      f.aliceApi.milestone.create({
        customerId: f.soloVisit.id,
        title: "Alice无组节点",
        date: "2027-01-01",
      })
    ).resolves.toMatchObject({ success: true });
    const created = milestoneRowsByTitle("Alice无组节点")[0];
    expect(created.customerGroupId).toBeNull();

    await expect(
      f.bobApi.milestone.create({
        customerId: f.soloVisit.id,
        title: "Bob无组越权",
        date: "2027-01-01",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      f.aliceApi.milestone.update({ id: f.soloMilestone.id, status: "done" })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.aliceApi.milestone.toggleStatus({ id: f.soloMilestone.id })
    ).resolves.toMatchObject({ success: true, status: "upcoming" });
    await expect(
      f.aliceApi.milestone.delete({ id: f.soloMilestone.id })
    ).resolves.toMatchObject({ success: true });
  });
});
