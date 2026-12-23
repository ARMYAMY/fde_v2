import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as relations from "@db/relations";
import * as policy from "../services/customerPolicy";
import * as scope from "@db/repositories/customer/writeScope";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: vi.fn(() => db), getSqliteClient: vi.fn(() => sqlite) };
});

import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";
import { canWriteCustomer, canWriteCustomerGroupIn, isVisitAtInFuture } from "../services/customerPolicy";
import { canReadVisitRawData, canReviewVisit } from "../services/visitAccessPolicy";
import { visitWriteTarget, writeTarget } from "@db/repositories/customer/writeScope";
import { canMaintainMaster } from "../../domain/customer/masterAccess";
import { compensateMissingAnalyses } from "../services/analysisService";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  // Use the shipped migration instead of creating tables during an API request.
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/customer-visit-materials.sql", import.meta.url), "utf8"));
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
      industry: "制造业",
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

describe("visit material registration", () => {
  it("replays a submission without writing a second visit or changing confirmed customer fields", async () => {
    const f = seed();
    const input = {
      submissionId: randomUUID(),
      customerGroupId: f.groupB.id,
      visitPurpose: "技术交流",
      participants: "客户甲、FDE 乙",
      content: "  脱敏的拜访纪要\n",
      fileName: "拜访纪要.txt",
    };
    const before = await f.bobApi.customerGroup.getBusinessState({ groupId: f.groupB.id });
    const [saved, retry] = await Promise.all([
      f.bobApi.customer.saveVisitMaterials(input),
      f.bobApi.customer.saveVisitMaterials(input),
    ]);
    expect(retry).toEqual(saved);
    expect(await f.bobApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).toEqual(before);
    const visits = await f.bobApi.customer.listByName({ name: f.groupB.name });
    expect(visits.filter(visit => visit.source === PENDING_VISIT_MATERIALS)).toEqual([
      expect.objectContaining({
        id: saved.visitId, industry: f.customerB.industry, visitAt: null, visitPurpose: input.visitPurpose, data: {},
      }),
    ]);
    expect(visits).toContainEqual(f.customerB);
    await expect(f.bobApi.customer.getVisitMaterials({ visitId: saved.visitId })).resolves.toEqual({
      version: 1, participants: input.participants, content: input.content, fileName: input.fileName,
    });
    await expect(f.aliceApi.customer.getVisitMaterials({ visitId: saved.visitId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.bobApi.customer.saveVisitMaterials({ ...input, content: "本次提交改了正文" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    await expect(f.bobApi.visitAnalysis.uploadTranscript({ customerId: saved.visitId, content: "旧入口不能覆盖待整理材料" }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await compensateMissingAnalyses()).toBe(0);
    expect(db.select().from(schema.analysisTasks).all()).toEqual([]);
  });

  it("rejects empty and unauthorized saves and rolls back a new customer if material storage fails", async () => {
    const f = seed();
    const input = { submissionId: randomUUID(), content: "脱敏拜访记录" };
    const initial = db.select().from(schema.customers).all();
    await expect(f.aliceApi.customer.saveVisitMaterials({ ...input, customerGroupId: f.groupB.id }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.aliceApi.customer.saveVisitMaterials({ ...input, newCustomerName: f.groupB.name }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.aliceApi.customer.saveVisitMaterials({ ...input, newCustomerName: "空白客户", content: " \n " }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.select().from(schema.customers).all()).toEqual(initial);

    await f.aliceApi.customer.saveVisitMaterials({ ...input, customerGroupId: f.groupA.id });
    sqlite.exec(`CREATE TRIGGER reject_fixture_material BEFORE INSERT ON customer_visit_materials
      WHEN NEW.content = '回滚夹具' BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;`);
    await expect(f.aliceApi.customer.saveVisitMaterials({
      submissionId: randomUUID(), newCustomerName: "失败后应回滚的客户", content: "回滚夹具",
    })).rejects.toThrow();
    expect((await f.aliceApi.customerGroup.list()).map(group => group.name)).not.toContain("失败后应回滚的客户");
    expect(await f.aliceApi.customer.listByName({ name: "失败后应回滚的客户" })).toEqual([]);
  });

  it("keeps renamed group visits reachable through the current customer directory", async () => {
    const f = seed();
    await f.aliceApi.customerGroup.rename({ id: f.groupA.id, name: "客户A新名称" });
    const saved = await f.aliceApi.customer.saveVisitMaterials({
      submissionId: randomUUID(),
      customerGroupId: f.groupA.id,
      content: "改名后的拜访",
      visitAt: 1_700_000_000,
    });
    expect((await f.aliceApi.customer.listByName({ name: f.customerA.name })).map(visit => visit.id).sort((a, b) => a - b))
      .toEqual([f.customerA.id, saved.visitId]);
    expect(await f.aliceApi.customer.getBySlug({ slug: saved.slug })).toMatchObject({
      customerGroupId: f.groupA.id, visitAt: new Date(1_700_000_000_000),
    });
  });

  it("does not add untracked schema to a database managed by an older bootstrap bundle", async () => {
    const actor = callerFor(createUser("user", "member-legacy-bootstrap"));
    // The shared fixture now applies the materials migration. Restore this
    // older-bundle case explicitly; afterEach rolls the DROP back to its savepoint.
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='customer_visit_materials'").get()).toBeDefined();
    sqlite.exec("DROP TABLE customer_visit_materials");
    sqlite.exec("CREATE TABLE fde_bootstrap_state (id INTEGER PRIMARY KEY)");
    const fingerprint = () => sqlite.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();
    const before = fingerprint();
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='customer_visit_materials'").get()).toBeUndefined();
    const input = {
      submissionId: randomUUID(), newCustomerName: "待升级数据库", content: "脱敏纪要",
    };
    await expect(actor.customer.saveVisitMaterials(input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(actor.customer.saveVisitMaterials(input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fingerprint()).toEqual(before);
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='customer_visit_materials'").get()).toBeUndefined();
    expect(await actor.customerGroup.list()).toEqual([]);
    expect(db.select().from(schema.customers).all()).toEqual([]);
  });
});

describe("customer read/write matrix (A, B, admin)", () => {
  it("limits unrelated project owners to directory fields across master and legacy visit routes", async () => {
    const f = seed();
    const groupId = f.groupB.id;
    sqlite.prepare("UPDATE projects SET owner_user_id=? WHERE id=?").run(f.alice.id, f.projectB.id);
    expect((await f.aliceApi.project.get({ projectId: f.projectB.id })).project.ownerUserId).toBe(f.alice.id);
    const entry = (await f.aliceApi.customerGroup.directory()).find(row => row.id === groupId);
    expect(entry).toEqual({ id: groupId, name: f.groupB.name, industry: f.customerB.industry });
    expect((await f.aliceApi.customerGroup.list()).find(row => row.id === groupId)).toEqual({ id: groupId, name: f.groupB.name });
    expect((await f.aliceApi.customer.list()).some(row => row.id === f.customerB.id)).toBe(false);
    const denied = { code: "FORBIDDEN" };
    await expect(f.aliceApi.customerGroup.getMaster({ groupId })).rejects.toMatchObject(denied);
    await expect(f.aliceApi.customerGroup.getMaster({ name: f.groupB.name })).rejects.toMatchObject(denied);
    await expect(f.aliceApi.customerGroup.visits({ groupId })).rejects.toMatchObject(denied);
    await expect(f.aliceApi.customer.listByName({ name: f.customerB.name })).rejects.toMatchObject(denied);
    await expect(f.aliceApi.customer.getBySlug({ slug: "customer-b" })).rejects.toMatchObject(denied);
    expect(await f.bobApi.customerGroup.getMaster({ groupId })).toMatchObject({ id: groupId, canWrite: true });
    expect(await f.adminApi.customerGroup.getMaster({ groupId })).toMatchObject({ id: groupId });
  });

  it("moves child editing to the assigned owner without granting visit deletion or cross-customer edits", async () => {
    const f = seed();
    const { aliceApi, bobApi, adminApi } = f;
    const groupId = f.groupB.id;
    const customerId = f.customerB.id;
    const denied = { code: "FORBIDDEN" };
    await bobApi.stakeholder.create({ customerId, role: "产品" });
    const [contact] = await bobApi.stakeholder.listByCustomer({ customerId });
    await adminApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: null, ownerUserId: f.bob.id });
    await bobApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: f.bob.id, ownerUserId: f.alice.id });
    const forged = { id: contact.id, customerId: f.customerA.id, role: "未授权修改" };
    await expect(bobApi.stakeholder.update(forged)).rejects.toMatchObject(denied);
    await expect(bobApi.stakeholder.delete({ id: contact.id })).rejects.toMatchObject(denied);
    await expect(bobApi.painPoint.update({ id: f.painB.id, pain: "旧负责人" })).rejects.toMatchObject(denied);
    await expect(bobApi.customer.update({ slug: "customer-b", summary: "旧负责人" })).rejects.toMatchObject(denied);
    await expect(bobApi.customerGroup.updateMaster({ groupId, name: "旧负责人" })).rejects.toMatchObject(denied);
    await expect(bobApi.weeklyProgress.upsert({ customerId, weekStart: "2026-11-16" })).rejects.toMatchObject(denied);
    await expect(aliceApi.customer.delete({ slug: "customer-b" })).rejects.toMatchObject(denied);
    await expect(bobApi.visitBrief.saveNotes({ briefId: f.briefB.id, notes: "原负责人" })).rejects.toMatchObject(denied);
    await aliceApi.visitBrief.saveNotes({ briefId: f.briefB.id, notes: "现负责人" });
    await aliceApi.stakeholder.update({ id: contact.id, role: "商务" });
    expect(await aliceApi.stakeholder.listByCustomer({ customerId })).toMatchObject([{ role: "商务" }]);
    await aliceApi.stakeholder.delete({ id: contact.id });
    expect(await aliceApi.stakeholder.listByCustomer({ customerId })).toEqual([]);
    await aliceApi.customer.update({ slug: "customer-b", summary: "现负责人" });
    await aliceApi.painPoint.update({ id: f.painB.id, pain: "现负责人" });
    await adminApi.pocScenario.delete({ id: f.pocB.id });
    await aliceApi.stakeholder.create({ customerId: f.customerA.id, role: "其他客户" });
    const [other] = await aliceApi.stakeholder.listByCustomer({ customerId: f.customerA.id });
    await adminApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: f.alice.id, ownerUserId: f.bob.id });
    const substitution = { id: other.id, customerId, role: "替换编号" };
    await expect(bobApi.stakeholder.update(substitution)).rejects.toMatchObject(denied);
    await expect(bobApi.stakeholder.delete({ id: other.id })).rejects.toMatchObject(denied);
    expect(await aliceApi.stakeholder.listByCustomer({ customerId: f.customerA.id })).toMatchObject([{ role: "其他客户" }]);
  });

  it("checks normalized names before legacy linking and keeps aggregate write flags consistent", async () => {
    const f = seed();
    const groupId = f.groupB.id;
    const customerId = f.customerB.id;
    await f.bobApi.aggregate.createTalkTrack({ customerId, script: "合成话术" });
    const visit = db.insert(schema.customers).values({
      slug: "orphan", name: "客户 Ｂ", userId: f.bob.id, data: {},
    }).returning().get();
    await f.adminApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: null, ownerUserId: f.alice.id });
    await expect(f.bobApi.customer.create({ name: visit.name, slug: "extra", data: {} })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.bobApi.customer.createFromPack({ name: "不同名", customerGroupId: groupId, slug: "pack", data: {} }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.bobApi.stakeholder.create({ customerId: visit.id, role: "旧归属" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await f.aliceApi.stakeholder.create({ customerId: visit.id, role: "新归属" });
    const [row] = await f.bobApi.aggregate.listAllTalkTracks();
    expect(row.canWrite).toBe(false);
    expect((await f.aliceApi.aggregate.listAllTalkTracks())[0].canWrite).toBe(true);
    await expect(f.bobApi.aggregate.deleteTalkTrack({ id: row.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await f.aliceApi.aggregate.deleteTalkTrack({ id: row.id });
  });

  it("keeps visit writes owner/admin only", async () => {
    const f = seed();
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
  it("applies historical visibility consistently to the project list and detail", async () => {
    const f = seed();
    const id = f.projectArchiveB.id;
    const outsider = callerFor(createUser("user", "outsider"));
    async function check(api: typeof outsider, allowed: boolean) {
      const list = await api.project.list({ limit: 30 });
      expect(list.items.some(row => row.id === id)).toBe(allowed);
      const detail = api.project.get({ projectId: id });
      if (allowed) await expect(detail).resolves.toMatchObject({ project: { id } });
      else await expect(detail).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const level = sqlite.prepare("UPDATE projects SET access_level=? WHERE id=?");
    db.insert(schema.projectMembers).values({
      projectId: id, userId: f.alice.id, role: "member", createdBy: f.bob.id,
    }).run();
    await check(outsider, true);
    level.run("restricted", id);
    await check(outsider, false);
    await check(f.aliceApi, true);
    level.run("confidential", id);
    await check(f.adminApi, true);
    await check(f.bobApi, true);
    await check(f.aliceApi, false);
    sqlite.prepare("UPDATE project_members SET can_view_confidential=1 WHERE project_id=? AND user_id=?").run(id, f.alice.id);
    await check(f.aliceApi, true);
    level.run("unknown", id);
    await check(f.aliceApi, false);
  });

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

// ── P1-1：管理员显式配置的客户组负责人必须获得写权 ──────────────

function assignGroupRole(
  groupId: number,
  role: string,
  userId: number,
  updatedBy: number
) {
  db.insert(schema.groupRoleAssignments)
    .values({ customerGroupId: groupId, role, userId, updatedBy })
    .run();
}

describe("customer group explicit role assignments", () => {
  it("does not turn historical group maintenance into a right to edit a different creator's visit", async () => {
    const f = seed();
    const groupId = f.groupB.id;
    const customerId = f.customerB.id;
    assignGroupRole(groupId, "sales", f.alice.id, f.admin.id);
    expect(await f.aliceApi.customerGroup.getMaster({ groupId })).toMatchObject({ canWrite: true });
    expect(await canReadVisitRawData(f.alice, customerId)).toBe(true);
    expect(await canReviewVisit(f.alice, customerId)).toBe(false);
    await expect(f.aliceApi.stakeholder.create({ customerId, role: "不能代写" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.select().from(schema.stakeholders).all()).toHaveLength(0);
    await f.bobApi.stakeholder.create({ customerId, role: "原拜访人" });
    expect((await f.bobApi.stakeholder.listByCustomer({ customerId }))[0].role).toBe("原拜访人");
  });

  it("rechecks master and visit ownership separately from source and review after handover", async () => {
    const f = seed();
    const groupId = f.groupB.id;
    const visitId = f.customerB.id;
    const permissions = (actor: TestUser) => db.transaction(tx => {
      const group = writeTarget(groupId, "", tx)!;
      const visit = visitWriteTarget(visitId, tx)!;
      const groupWrite = canWriteCustomerGroupIn(actor, groupId, tx);
      return {
        master: canMaintainMaster(actor, group.ownerId, groupWrite),
        visit: canWriteCustomer(actor, visit),
        groupWrite,
      };
    });
    await f.adminApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: null, ownerUserId: f.bob.id });
    expect(permissions(f.bob)).toEqual({ master: true, visit: true, groupWrite: true });
    await f.bobApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: f.bob.id, ownerUserId: f.alice.id });
    expect(permissions(f.bob)).toEqual({ master: false, visit: false, groupWrite: false });
    expect(permissions(f.alice)).toEqual({ master: true, visit: true, groupWrite: false });
    expect(permissions(f.admin)).toEqual({ master: true, visit: true, groupWrite: true });
    expect(await canReadVisitRawData(f.alice, visitId)).toBe(false);
    expect(await canReviewVisit(f.alice, visitId)).toBe(false);
    // The creator's independent source access is not authorization to adopt.
    expect(await canReadVisitRawData(f.bob, visitId)).toBe(true);
    await expect(f.bobApi.customerGroup.getMaster({ groupId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.bobApi.stakeholder.create({ customerId: visitId, role: "原负责人" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    assignGroupRole(groupId, "project_manager", f.alice.id, f.admin.id);
    expect(await canReviewVisit(f.bob, visitId)).toBe(false);
    expect(await canReviewVisit(f.alice, visitId)).toBe(true);
    expect(permissions(f.alice).groupWrite).toBe(true);
  });

  it("validates a matching master before the directory has linked its first visit", async () => {
    const f = seed();
    const api = f.aliceApi;
    const master = await api.customerGroup.createMaster({ name: "试点A" });
    const slug = "pending-directory-link";
    await api.customer.create({ slug, name: "试点 Ａ", data: {} });
    const row = () => db.select().from(schema.customers).all().find(r => r.slug === slug)!;
    const before = row();
    expect(before.customerGroupId).toBeNull();
    const history = () => db.select().from(schema.customerStageHistory).all();
    const previous = history();
    const wrong = db.insert(schema.stages).values({ name: "项目", order: 2, stageType: "project" }).returning().get();
    const change = (stageId: number) => api.customer.updateStage({ customerId: before.id, stageId });
    await expect(change(wrong.id)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(row()).toEqual(before);
    await api.customerGroup.directory();
    expect(row().customerGroupId).toBe(master.id);
    const state = () => api.customerGroup.getBusinessState({ groupId: master.id });
    expect((await state()).currentStageId).toBe(before.stageId);
    expect(history()).toEqual(previous);
    await change(f.opportunityStage.id);
    expect((await state()).currentStageId).toBe(f.opportunityStage.id);
    expect(history()).toHaveLength(previous.length + 1);
  });

  it("serializes contact and group state writes with handover across processes, then rejects the former owner", async () => {
    const f = seed();
    const groupId = f.groupB.id;
    await f.adminApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: null, ownerUserId: f.bob.id });
    await f.bobApi.stakeholder.create({ customerId: f.customerB.id, role: "测试联系人" });
    const { id } = db.select().from(schema.stakeholders).get()!;
    // A private copy of the synthetic fixture gives the second process its own SQLite connection.
    const file = join(tmpdir(), "customer-write-" + randomUUID() + ".sqlite");
    writeFileSync(file, sqlite.serialize(), { flag: "wx", mode: 0o600 });
    const client = new Database(file);
    const copy = drizzle(client, { schema: { ...schema, ...relations } });
    const transfer = () => execFileSync(process.execPath, ["-e", `
      const peer = require("better-sqlite3")(process.argv[1], { timeout: 0, fileMustExist: true });
      const [next, group, prior] = process.argv.slice(2).map(Number);
      try {
        const result = peer.transaction(() => peer.prepare(
          "UPDATE customer_master_profiles SET initial_follower_user_id=? WHERE customer_group_id=? AND initial_follower_user_id=?"
        ).run(next, group, prior)).immediate();
        process.stdout.write(String(result.changes));
      } catch (error) {
        if (error.code !== "SQLITE_BUSY") throw error;
        process.stdout.write(error.code);
      } finally { peer.close(); }
    `, file, String(f.alice.id), String(groupId), String(f.bob.id)], { encoding: "utf8", timeout: 5000 });
    const lookup = scope.visitWriteTarget;
    const probe = vi.spyOn(scope, "visitWriteTarget");
    const checkGroup = policy.requireCustomerGroupWrite;
    const groupProbe = vi.spyOn(policy, "requireCustomerGroupWrite");
    try {
      client.pragma("journal_mode = WAL");
      vi.mocked(getDb).mockReturnValue(copy);
      vi.mocked(getSqliteClient).mockReturnValue(client);
      let concurrent = "";
      probe.mockImplementationOnce((...args) => {
        const target = lookup(...args);
        concurrent = transfer(); // Between the owner read and the actual UPDATE.
        return target;
      });
      const former = f.bobApi.stakeholder;
      await former.update({ id, role: "先写入" });
      expect(concurrent).toBe("SQLITE_BUSY");
      copy.insert(schema.stages).values({ name: "项目启动", order: 2, stageType: "project" }).run();
      const groupApi = f.bobApi.customerGroup;
      const convert = () => groupApi.convertToProject({ groupId });
      const setState = (primaryBusinessState: "opportunity" | "project") =>
        groupApi.setBusinessState({ groupId, primaryBusinessState });
      for (const change of [convert, () => setState("opportunity")]) {
        concurrent = "";
        groupProbe.mockImplementationOnce((...args) => {
          const group = checkGroup(...args);
          concurrent = transfer();
          return group;
        });
        expect(await change()).toMatchObject({ changed: true });
        expect(concurrent).toBe("SQLITE_BUSY");
      }
      const snapshot = () => ({
        groups: copy.select().from(schema.customerGroups).all(),
        visits: copy.select().from(schema.customers).all(),
        business: copy.select().from(schema.businessStateHistory).all(),
        stages: copy.select().from(schema.customerStageHistory).all(),
      });
      const before = snapshot();
      expect(before.business).toHaveLength(2);
      expect(before.stages).toHaveLength(2);
      expect(transfer()).toBe("1");
      await expect(convert()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(setState("project")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(setState("opportunity")).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(snapshot()).toEqual(before);
      const saved = copy.select().from(schema.stakeholders).get();
      expect(saved).toMatchObject({ id, role: "先写入" });
      await expect(former.update({ id, role: "越权" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(former.delete({ id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(copy.select().from(schema.stakeholders).get()).toEqual(saved);
      await f.aliceApi.stakeholder.delete({ id });
      expect(copy.select().from(schema.stakeholders).all()).toHaveLength(0);
    } finally {
      groupProbe.mockRestore();
      probe.mockRestore();
      vi.mocked(getDb).mockReturnValue(db);
      vi.mocked(getSqliteClient).mockReturnValue(sqlite);
      client.close();
      unlinkSync(file);
    }
  }, 20_000);

  it("applies the same group and stage rules after transfer through both stage routes", async () => {
    const f = seed();
    const groupId = f.groupB.id;
    // The November 3 row, not the November 2 visit, supplies the group stage.
    const customerId = f.deletableCustomer.id;
    const api = f.aliceApi;
    await f.adminApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: null, ownerUserId: f.bob.id });
    await f.bobApi.customerGroup.transferOwner({ groupId, expectedOwnerUserId: f.bob.id, ownerUserId: f.alice.id });
    const wrong = db.insert(schema.stages).values({ name: "项目", order: 2, stageType: "project" }).returning().get();
    const change = (stageId: number) => api.customer.updateStage({ customerId, stageId, changedBy: f.bob.id });
    const group = (stageId: number) => api.customerGroup.setStage({ groupId, stageId });
    const state = () => api.customerGroup.getBusinessState({ groupId });
    const history = () => db.select().from(schema.customerStageHistory).all();
    const before = await state();
    const original = history();
    for (const send of [change, group]) {
      await expect(send(f.opportunityStage.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await state()).toEqual(before);
    assignGroupRole(groupId, "sales", f.alice.id, f.admin.id);
    for (const send of [change, group]) {
      await expect(send(wrong.id)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect((await state()).currentStageId).toEqual(before.currentStageId);
    expect(history()).toEqual(original);
    await change(f.opportunityStage.id);
    expect((await state()).currentStageId).toBe(f.opportunityStage.id);
    expect(await group(f.opportunityStage.id)).toMatchObject({ changed: false });
    expect(history()).toHaveLength(original.length + 1);
    expect(history().at(-1)).toMatchObject({ customerId, changedBy: f.alice.id });
    await api.customer.updateStage({ customerId: f.customerB.id, stageId: wrong.id });
    expect((await state()).currentStageId).toBe(f.opportunityStage.id);
    const isolated = db.insert(schema.customers).values({ slug: "alone", userId: f.alice.id, name: "独立", data: {} }).returning().get();
    await expect(api.customer.updateStage({ customerId: isolated.id, stageId: wrong.id })).resolves.toMatchObject({ success: true });
  });

  it("joins admin / explicit group owner / latest visit creator and nothing else", async () => {
    const f: Seed = seed();
    const carol = createUser("user", "member-c");
    const carolApi = callerFor(carol);

    // 基线：Alice 既不是 B 组最新拜访创建人，也没有显式角色 → 只读。
    await expect(f.aliceApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.aliceApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-A改名" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 指派在 A 组不跨组生效：Alice 对 B 组仍只读。
    assignGroupRole(f.groupA.id, "sales", f.alice.id, f.admin.id);
    await expect(
      f.aliceApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-A改名" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 被指派为 B 组销售负责人后，组级写操作全部放行（前端 canWrite 同步为真）。
    assignGroupRole(f.groupB.id, "sales", f.alice.id, f.admin.id);
    expect(
      (await f.aliceApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).canWrite
    ).toBe(true);
    await expect(
      f.aliceApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-负责人改名" })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.aliceApi.customerGroup.setStage({
        groupId: f.groupB.id,
        stageId: f.opportunityStage.id,
      })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.aliceApi.customerGroup.setBusinessState({
        groupId: f.groupB.id,
        primaryBusinessState: "opportunity",
      })
    ).resolves.toMatchObject({ success: true, changed: false });
    await expect(
      f.aliceApi.visitBrief.saveNotes({
        briefId: f.briefB.id,
        notes: "负责人补充备注",
      })
    ).resolves.toMatchObject({ success: true });

    // 最新拜访创建人（Bob）的原有写权保留。
    await expect(
      f.bobApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-创建人改名" })
    ).resolves.toMatchObject({ success: true });
    await expect(
      f.bobApi.visitBrief.saveNotes({
        briefId: f.briefB.id,
        notes: "创建人补充备注",
      })
    ).resolves.toMatchObject({ success: true });

    // 未指派的普通成员（Carol）仍不可写，也不能通过简报备注绕过。
    await expect(
      carolApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-C改名" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      carolApi.visitBrief.saveNotes({
        briefId: f.briefB.id,
        notes: "未指派成员写备注",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(carolApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 非“负责人”角色（如未来新增的观察角色）不得被误授权。
    assignGroupRole(f.groupB.id, "observer", carol.id, f.admin.id);
    await expect(
      carolApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-观察员改名" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 管理员继续不受限。
    await expect(
      f.adminApi.customerGroup.rename({ id: f.groupB.id, name: "客户B-管理员改名" })
    ).resolves.toMatchObject({ success: true });
  });

  it.each(["sales", "technical", "project_manager"] as const)(
    "treats an assigned %s owner as a group writer",
    async role => {
      const f: Seed = seed();
      const owner = createUser("user", `role-owner-${role}`);
      const ownerApi = callerFor(owner);
      assignGroupRole(f.groupB.id, role, owner.id, f.admin.id);

      expect(
        (await ownerApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).canWrite
      ).toBe(true);
      await expect(
        ownerApi.customerGroup.setStage({
          groupId: f.groupB.id,
          stageId: f.opportunityStage.id,
        })
      ).resolves.toMatchObject({ success: true });
    }
  );

  it("lets an assigned owner convert the group to a project but keeps unassigned members blocked", async () => {
    const f: Seed = seed();
    const owner = createUser("user", "convert-owner");
    const ownerApi = callerFor(owner);
    const outsider = createUser("user", "convert-outsider");
    const outsiderApi = callerFor(outsider);
    assignGroupRole(f.groupB.id, "project_manager", owner.id, f.admin.id);
    db.insert(schema.stages)
      .values({ name: "项目启动", order: 1, stageType: "project" })
      .run();

    await expect(
      ownerApi.customerGroup.convertToProject({ groupId: f.groupB.id, note: "负责人转项目" })
    ).resolves.toMatchObject({ success: true, changed: true });

    // 转变后未指派成员仍在守卫处被拒（而不是命中 changed:false 的短路）。
    await expect(
      outsiderApi.customerGroup.convertToProject({ groupId: f.groupB.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

// ── P1-3：未来 visitAt 不得篡改客户组“最新拜访”归属 ────────────

describe("createFromPack visitAt range", () => {
  async function createVisit(
    f: Seed,
    slug: string,
    visitAt: number | undefined
  ) {
    return f.aliceApi.customer.createFromPack({
      slug,
      name: `拜访时间校验-${slug}`,
      data: {},
      customerGroupId: f.groupB.id,
      visitAt,
    });
  }

  it("rejects future visitAt before writing, so it cannot lock group ownership", async () => {
    const f: Seed = seed();
    const nowSec = Math.floor(Date.now() / 1000);

    // 未来时间被明确拒绝，且拒绝发生在写入前：不会产生抢占“最新拜访”的行。
    await expect(createVisit(f, "future-takeover", nowSec + 86_400)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("拜访时间不能晚于当前时间"),
    });
    const rows = sqlite
      .prepare("SELECT id FROM customers WHERE slug = ?")
      .all("future-takeover");
    expect(rows).toHaveLength(0);

    // Alice 仍不是 B 组写权限人（未来日期没有生效）。
    await expect(f.aliceApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Bob 作为当前最新真实拜访创建人仍可写。
    expect(
      (await f.bobApi.customerGroup.getBusinessState({ groupId: f.groupB.id })).canWrite
    ).toBe(true);

    // 当前时间、历史补录和 5 分钟时钟容差内的时间允许；超出容差拒绝。
    await expect(createVisit(f, "current-visit", nowSec)).resolves.toMatchObject({
      success: true,
    });
    await expect(
      createVisit(f, "past-visit", Date.parse("2026-10-01T00:00:00Z") / 1000)
    ).resolves.toMatchObject({ success: true });
    await expect(createVisit(f, "tolerance-visit", nowSec + 4 * 60)).resolves.toMatchObject({
      success: true,
    });
    await expect(createVisit(f, "beyond-tolerance-visit", nowSec + 6 * 60)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("compares absolute epoch time with a 5-minute tolerance regardless of offset notation", () => {
    const now = Date.parse("2026-11-23T12:00:00Z");
    expect(isVisitAtInFuture(Date.parse("2026-11-23T12:04:59Z") / 1000, now)).toBe(false);
    expect(isVisitAtInFuture(Date.parse("2026-11-23T12:05:00Z") / 1000, now)).toBe(false);
    expect(isVisitAtInFuture(Date.parse("2026-11-23T12:05:01Z") / 1000, now)).toBe(true);
    // 同一绝对时刻换成不同时区写法，结果一致（校验只看 epoch）。
    expect(isVisitAtInFuture(Date.parse("2026-11-23T20:06:00+08:00") / 1000, now)).toBe(true);
    expect(isVisitAtInFuture(Date.parse("2026-11-23T04:06:00-08:00") / 1000, now)).toBe(true);
    // 时区偏移很大但绝对时间在过去：允许历史补录。
    expect(isVisitAtInFuture(Date.parse("2026-11-23T00:00:00+14:00") / 1000, now)).toBe(false);
  });
});


it("keeps standalone master permissions and profile fields when an authorized actor registers its first material", async () => {
  const f = seed();
  const master = await f.aliceApi.customerGroup.createMaster({ name: "零拜访主档衔接", industry: "虚构保留行业", focusStageId: f.opportunityStage.id });
  const before = await f.aliceApi.customerGroup.getMaster({ groupId: master.id });
  expect(before).toMatchObject({ canWrite: true, visits: [] });
  const input = { submissionId: randomUUID(), customerGroupId: master.id, content: "主档首份虚构纪要" };
  // #210 granted this follower basic profile maintenance only, not group writes.
  await expect(f.aliceApi.customer.saveVisitMaterials(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const saved = await f.adminApi.customer.saveVisitMaterials(input);
  const after = await f.aliceApi.customerGroup.getMaster({ groupId: master.id });
  expect(after).toMatchObject({ id: master.id, industry: before!.industry, focusStageId: before!.focusStageId,
    initialFollowerName: before!.initialFollowerName, visits: [expect.objectContaining({ id: saved.visitId, visitAt: null })] });
  expect((await f.aliceApi.customerGroup.directory()).find(group => group.id === master.id))
    .toMatchObject({ name: master.name, industry: "虚构保留行业", latestSummary: null });
});

it("does not hide the confirmed directory summary behind newly registered pending materials", async () => {
  const f = seed();
  sqlite.prepare("UPDATE customers SET summary=? WHERE customer_group_id=?").run("已有虚构确认摘要", f.groupB.id);
  await f.bobApi.customer.saveVisitMaterials({ submissionId: randomUUID(), customerGroupId: f.groupB.id, content: "新资料没有生成摘要" });
  expect((await f.bobApi.customerGroup.directory()).find(group => group.id === f.groupB.id))
    .toMatchObject({ latestSummary: "已有虚构确认摘要", visits: expect.arrayContaining([
      expect.objectContaining({ source: PENDING_VISIT_MATERIALS }), expect.objectContaining({ id: f.customerB.id }),
    ]) });
});
