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

beforeEach(() => sqlite.exec("SAVEPOINT customer_access_test"));
afterEach(() => sqlite.exec("ROLLBACK TO customer_access_test; RELEASE customer_access_test"));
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

function seed() {
  const alice = createUser("user", "member-a");
  const bob = createUser("user", "member-b");
  const admin = createUser("admin", "admin-1");

  const opportunityStage = db
    .insert(schema.stages)
    .values({ name: "初筛", order: 1, stageType: "opportunity", isDefault: 1 })
    .returning()
    .get();

  const groupA = db
    .insert(schema.customerGroups)
    .values({ name: "客户A", normalizedName: "客户a" })
    .returning()
    .get();
  const groupB = db
    .insert(schema.customerGroups)
    .values({ name: "客户B", normalizedName: "客户b" })
    .returning()
    .get();

  const customerA = db
    .insert(schema.customers)
    .values({
      slug: "customer-a",
      name: "客户A",
      data: { customer_summary: "A 的客户" },
      source: "upload",
      userId: alice.id,
      createdByName: alice.username,
      customerGroupId: groupA.id,
      visitAt: new Date("2026-11-01T00:00:00Z"),
    })
    .returning()
    .get();

  const customerB = db
    .insert(schema.customers)
    .values({
      slug: "customer-b",
      name: "客户B",
      data: { customer_summary: "B 的客户" },
      source: "upload",
      userId: bob.id,
      createdByName: bob.username,
      customerGroupId: groupB.id,
      visitAt: new Date("2026-11-02T00:00:00Z"),
    })
    .returning()
    .get();

  const deletableCustomer = db
    .insert(schema.customers)
    .values({
      slug: "customer-b-to-delete",
      name: "客户B待删除",
      data: {},
      source: "upload",
      userId: bob.id,
      createdByName: bob.username,
      customerGroupId: groupB.id,
      visitAt: new Date("2026-11-03T00:00:00Z"),
    })
    .returning()
    .get();

  const painB = db
    .insert(schema.painPoints)
    .values({ customerId: customerB.id, pain: "B 的痛點", urgency: "medium" })
    .returning()
    .get();
  const pocB = db
    .insert(schema.pocScenarios)
    .values({ customerId: customerB.id, name: "B 的 POC" })
    .returning()
    .get();
  const progressB = db
    .insert(schema.weeklyProgress)
    .values({ customerId: customerB.id, weekStart: "2026-11-16", nextPlan: "B 的计划" })
    .returning()
    .get();
  const milestoneB = db
    .insert(schema.milestones)
    .values({
      customerId: customerB.id,
      customerGroupId: groupB.id,
      title: "B 的里程碑",
      date: "2026-12-01",
    })
    .returning()
    .get();
  const briefB = db
    .insert(schema.visitBriefs)
    .values({
      customerGroupId: groupB.id,
      briefJson: { snapshot: "B 的简报" },
      promptVersion: "fixture-v1",
      model: "fixture-model",
    })
    .returning()
    .get();

  const projectB = db
    .insert(schema.projects)
    .values({
      code: "FDE-2026-0001",
      customerGroupId: groupB.id,
      name: "B 的项目",
      ownerUserId: bob.id,
      accessLevel: "internal",
      version: 0,
    })
    .returning()
    .get();
  db.insert(schema.projectMembers)
    .values({
      projectId: projectB.id,
      userId: bob.id,
      role: "owner",
      canViewConfidential: 1,
      createdBy: bob.id,
    })
    .run();

  const projectArchiveB = db
    .insert(schema.projects)
    .values({
      code: "FDE-2026-0002",
      customerGroupId: groupB.id,
      name: "B 的待归档项目",
      ownerUserId: bob.id,
      accessLevel: "internal",
      version: 0,
    })
    .returning()
    .get();

  const restrictedProjectB = db
    .insert(schema.projects)
    .values({
      code: "FDE-2026-0003",
      customerGroupId: groupB.id,
      name: "B 的受限项目",
      ownerUserId: bob.id,
      accessLevel: "restricted",
      version: 0,
    })
    .returning()
    .get();

  return {
    alice,
    bob,
    admin,
    aliceApi: callerFor(alice),
    bobApi: callerFor(bob),
    adminApi: callerFor(admin),
    opportunityStage,
    groupA,
    groupB,
    customerA,
    customerB,
    deletableCustomer,
    painB,
    pocB,
    progressB,
    milestoneB,
    briefB,
    projectB,
    projectArchiveB,
    restrictedProjectB,
  };
}

type Seed = ReturnType<typeof seed>;

describe("customer read/write matrix (A, B, admin)", () => {
  it("lets ordinary members read other members' customers but keeps writes owner/admin only", async () => {
    const f: Seed = seed();

    // 读取：A 可以看到 B 的客户与客户资料（只读）。
    const readByName = await f.aliceApi.customer.listByName({ name: f.customerB.name });
    expect(readByName.map(row => row.slug)).toContain("customer-b");
    const readBySlug = await f.aliceApi.customer.getBySlug({ slug: "customer-b" });
    expect(readBySlug?.userId).toBe(f.bob.id);
    expect((await f.aliceApi.painPoint.listByCustomer({ customerId: f.customerB.id })).length).toBeGreaterThan(0);

    // 客户主记录写：A 改 B 的客户被拒绝。
    await expect(
      f.aliceApi.customer.update({ slug: "customer-b", summary: "A 试图修改" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.customer.updateStage({ customerId: f.customerB.id, stageId: f.opportunityStage.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 本人写：B 可以修改自己的客户。
    await expect(
      f.bobApi.customer.update({ slug: "customer-b", summary: "B 正常修改" })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.bobApi.customer.updateStage({ customerId: f.customerB.id, stageId: f.opportunityStage.id })
    ).resolves.toMatchObject({ success: true });

    // 管理员全量：可修改 B 的客户。
    await expect(
      f.adminApi.customer.update({ slug: "customer-b", summary: "管理员修改" })
    ).resolves.toMatchObject({ success: true });

    // 删除仍保持管理员限定；普通成员即使能读也不能删。
    await expect(
      f.aliceApi.customer.delete({ slug: "customer-b-to-delete" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.adminApi.customer.delete({ slug: "customer-b-to-delete" })
    ).resolves.toMatchObject({ success: true });
  });

  it("blocks direct API writes to another member's customer sub-resources (UI bypass)", async () => {
    const f: Seed = seed();

    await expect(
      f.aliceApi.painPoint.update({ id: f.painB.id, pain: "A 绕过 UI 修改" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.pocScenario.delete({ id: f.pocB.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.weeklyProgress.upsert({ customerId: f.customerB.id, weekStart: "2026-11-16", nextPlan: "A 绕过" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.milestone.delete({ id: f.milestoneB.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.visitBrief.saveNotes({ briefId: f.briefB.id, notes: "A 绕过 UI 写备注" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 客户组级操作同样按“最新拜访创建人”收口。
    await expect(
      f.aliceApi.customerGroup.setStage({ groupId: f.groupB.id, stageId: f.opportunityStage.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.bobApi.customerGroup.setStage({ groupId: f.groupB.id, stageId: f.opportunityStage.id })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.adminApi.customerGroup.setStage({ groupId: f.groupB.id, stageId: f.opportunityStage.id })
    ).resolves.toMatchObject({ success: true });

    // 本人仍可写自己的子资源。
    await expect(
      f.bobApi.painPoint.update({ id: f.painB.id, pain: "B 正常修改" })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.bobApi.milestone.delete({ id: f.milestoneB.id })
    ).resolves.toMatchObject({ success: true });
  });

  it("records the authenticated creator on customer.create so a non-admin can edit their own new record", async () => {
    const f: Seed = seed();
    await f.aliceApi.customer.create({
      slug: "customer-a-new",
      name: "客户A新建",
      data: {},
      source: "upload",
    });
    // 直接用 SQL 读取落库结果，核对创建人归属。
    const row = sqlite
      .prepare("SELECT id, user_id as userId FROM customers WHERE slug = ?")
      .get("customer-a-new") as { id: number; userId: number };
    expect(row.userId).toBe(f.alice.id);

    await expect(
      f.bobApi.customer.update({ slug: "customer-a-new", summary: "B 试图修改 A 新建客户" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.customer.update({ slug: "customer-a-new", summary: "A 修改自己新建客户" })
    ).resolves.toMatchObject({ success: true });
  });
});

describe("project read/write matrix (A, B, admin)", () => {
  it("lets members read internal projects but only owner/active members can write them", async () => {
    const f: Seed = seed();

    // 读取：A 可读 B 的 internal 项目，但 abilities 标记为只读。
    const detail = await f.aliceApi.project.get({ projectId: f.projectB.id });
    expect(detail.project.name).toBe("B 的项目");
    expect(detail.abilities.canEdit).toBe(false);
    expect(detail.abilities.canManage).toBe(false);

    // 受限项目：A 不是成员，连读取也拿不到。
    await expect(
      f.aliceApi.project.get({ projectId: f.restrictedProjectB.id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 列表同样不包含无权读取的 restricted 项目。
    const list = await f.aliceApi.project.list({ limit: 30 });
    expect(list.items.some(item => item.id === f.projectB.id)).toBe(true);
    expect(list.items.some(item => item.id === f.restrictedProjectB.id)).toBe(false);

    // 项目写：A 改/归档/加成员都被拒绝。
    await expect(
      f.aliceApi.project.update({ projectId: f.projectB.id, expectedVersion: 0, name: "A 越权改名" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.project.archive({ projectId: f.projectArchiveB.id, expectedVersion: 0, reason: "A 越权归档" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.project.addMember({
        projectId: f.projectB.id,
        userId: f.alice.id,
        role: "observer",
        canViewConfidential: false,
        expectedProjectVersion: 0,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 本人写：B 可编辑自己的项目；归档作为项目删除的等价破坏性操作也必须由负责人执行。
    await expect(
      f.bobApi.project.update({ projectId: f.projectB.id, expectedVersion: 0, name: "B 正常改名" })
    ).resolves.toMatchObject({ name: "B 正常改名" });
    await expect(
      f.bobApi.project.archive({ projectId: f.projectArchiveB.id, expectedVersion: 0, reason: "B 归档自己的项目" })
    ).resolves.toMatchObject({ status: "archived" });

    // 管理员全量（B 的编辑已把版本推进到 1）。
    await expect(
      f.adminApi.project.update({ projectId: f.projectB.id, expectedVersion: 1, name: "管理员改名" })
    ).resolves.toMatchObject({ name: "管理员改名" });
  });
});
