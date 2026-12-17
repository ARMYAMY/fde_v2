import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { accessRequestSchema } from "@db/access-request-schema";
import * as schema from "@db/schema";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";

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
  for (const statement of await generateSQLiteMigration(empty, current))
    sqlite.exec(statement);
  sqlite.exec(accessRequestSchema);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT access_search_test"));
afterEach(() =>
  sqlite.exec(
    "ROLLBACK TO access_search_test; RELEASE access_search_test"
  )
);
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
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

function callerFor(user: {
  id: number;
  role: string;
  username: string;
  displayName: string | null;
}) {
  return appRouter.createCaller({
    user,
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

function createGroup(name: string) {
  return db
    .insert(schema.customerGroups)
    .values({
      name,
      normalizedName: normalizeCustomerGroupName(name),
    })
    .returning()
    .get();
}

describe("accessRequest.searchTargets", () => {
  it("limits directory results to approved fields and pages by stable group ID", async () => {
    const owner = createUser("user", "holder");
    const actor = createUser("user", "applicant");
    const first = createGroup("样例集团甲");
    const second = createGroup("样例集团乙");
    const removed = createGroup("样例集团丙");
    db.delete(schema.customerGroups).where(eq(schema.customerGroups.id, removed.id)).run();
    db.insert(schema.customerMasterProfiles).values({
      customerGroupId: first.id, industry: "制造业", initialFollowerUserId: owner.id,
    }).run();
    db.insert(schema.customers).values({
      name: second.name, slug: "example", customerGroupId: second.id,
      industry: "物流业", data: { confidential: "private" }, summary: "private", userId: actor.id,
    }).run();
    const search = callerFor(actor).accessRequest.searchTargets;
    const input = { objectType: "customer" as const, keyword: " 样例 集团 ", limit: 1 };
    expect(await search(input)).toEqual({
      items: [{ objectType: "customer", id: first.id, name: first.name, industry: "制造业", canApply: true }],
      nextCursor: first.id,
    });
    expect(await search({ ...input, cursor: first.id })).toEqual({
      items: [{ objectType: "customer", id: second.id, name: second.name, industry: "物流业", canApply: false }],
      nextCursor: null,
    });
    expect((await search({ ...input, keyword: String(first.id) })).items[0].id).toBe(first.id);
    expect((await search({ ...input, keyword: "%" })).items).toEqual([]);
    expect((await callerFor(owner).accessRequest.searchTargets(input)).items[0].canApply).toBe(false);
  });

  it("links new and historical visits on the first search, without a directory warmup", async () => {
    const creator = callerFor(createUser("user", "creator"));
    const reader = callerFor(createUser("user", "other"));
    await creator.customer.create({
      name: "合成厂甲", slug: "first-search", industry: "制造业", summary: "不可返回", data: {},
    });
    db.insert(schema.customers).values([
      { name: "合成厂乙", slug: "older", data: {}, industry: "农业" },
      { name: "合成厂 乙", slug: "older-duplicate", data: {}, industry: "农业" },
    ]).run();
    const input = { objectType: "customer" as const, keyword: "合成厂", limit: 1 };
    const first = await reader.accessRequest.searchTargets(input);
    expect(first.nextCursor).toBe(first.items[0].id);
    const second = await reader.accessRequest.searchTargets({ ...input, cursor: first.items[0].id });
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(all).toHaveLength(2);
    const target = all.find(item => item.name === "合成厂甲")!;
    expect(target).toEqual({ objectType: "customer", id: expect.any(Number), name: "合成厂甲",
      industry: "制造业", canApply: true });
    expect(await reader.accessRequest.searchTargets(input)).toEqual(first);
    expect(db.select().from(schema.customerGroups).all()).toHaveLength(2);
    const visits = db.select().from(schema.customers).all();
    expect(visits.every(row => row.customerGroupId !== null)).toBe(true);
    expect(new Set(visits.map(row => row.customerGroupId)).size).toBe(2);
    await expect(reader.customerGroup.getMaster({ groupId: target.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await creator.accessRequest.searchTargets({ ...input, keyword: "合成厂甲" })).items[0].canApply).toBe(false);
    expect(await creator.customerGroup.getMaster({ groupId: target.id })).toMatchObject({ id: target.id });
  });

  it("only discovers exact project codes and checks live clearance on each request", async () => {
    const owner = createUser("user", "project-owner");
    const actor = createUser("user", "candidate");
    const group = createGroup("客户");
    const project = db.insert(schema.projects).values({
      customerGroupId: group.id, ownerUserId: owner.id, code: "FDE-2026-0001",
      name: "合成项目", background: "private", accessLevel: "restricted",
    }).returning().get();
    const api = callerFor(actor);
    const search = (keyword: string) => api.accessRequest.searchTargets({ objectType: "project", keyword });
    const empty = { items: [], nextCursor: null };
    const target = { objectType: "project", id: project.id, name: project.name, code: project.code };
    for (const keyword of [project.name, "FDE-2026", "FDE-2026-%", "missing"]) {
      expect(await search(keyword)).toEqual(empty);
    }
    expect(await search(project.code)).toEqual({ items: [{ ...target, canApply: true }], nextCursor: null });
    await expect(api.project.get({ projectId: project.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const setLevel = sqlite.prepare("UPDATE projects SET access_level=? WHERE id=?");
    setLevel.run("confidential", project.id);
    expect(await search(project.code)).toEqual(empty);
    db.insert(schema.projectMembers).values({
      projectId: project.id, userId: actor.id, role: "member", createdBy: owner.id,
    }).run();
    expect(await search(project.code)).toEqual(empty);
    sqlite.prepare("UPDATE project_members SET can_view_confidential=1 WHERE user_id=?").run(actor.id);
    expect(await search(project.code)).toEqual({ items: [{ ...target, canApply: false }], nextCursor: null });
    sqlite.prepare("UPDATE project_members SET left_at=unixepoch() WHERE user_id=?").run(actor.id);
    expect(await search(project.code)).toEqual(empty);
    setLevel.run("internal", project.id);
    expect(await search(project.code)).toEqual(empty);
    setLevel.run("restricted", project.id);
    sqlite.prepare("UPDATE projects SET status='deleted' WHERE id=?").run(project.id);
    expect(await search(project.code)).toEqual(empty);
  });

  it("requires a session and rejects empty queries, unsafe page sizes and forged identities", async () => {
    const input = { objectType: "customer" as const, keyword: "合成" };
    const anonymous = appRouter.createCaller({
      user: null, req: new Request("http://fixture.invalid"), resHeaders: new Headers(),
    });
    await expect(anonymous.accessRequest.searchTargets(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const api = callerFor(createUser("user", "reader"));
    for (const extra of [{ keyword: "  " }, { limit: 31 }, { cursor: -1 }, { userId: 2 }]) {
      await expect(api.accessRequest.searchTargets({ ...input, ...extra })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });
});

describe("accessRequest.submit", () => {
  it("switches master access and application eligibility without transferring the project", async () => {
    const from = createUser("user", "previous");
    const to = createUser("user", "next");
    const before = callerFor(from);
    const after = callerFor(to);
    const group = await before.customerGroup.createMaster({ name: "交接客户" });
    const groupId = group.id;
    const project = db.insert(schema.projects).values({ code: "HANDOVER", name: "独立项目",
      customerGroupId: groupId, ownerUserId: from.id, accessLevel: "restricted" }).returning().get();
    const input = { objectType: "customer" as const, objectId: groupId, reason: "查看" };
    expect(await before.accessRequest.submit(input)).toEqual({ status: "already_readable" });
    await expect(after.customerGroup.getMaster({ groupId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await before.customerGroup.transferOwner({ groupId, expectedOwnerUserId: from.id, ownerUserId: to.id });
    await expect(before.customerGroup.getMaster({ groupId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(before.customerGroup.updateMaster({ groupId, name: "旧负责人修改" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await before.accessRequest.submit(input)).toMatchObject({ status: "pending", created: true });
    expect(await after.accessRequest.submit(input)).toEqual({ status: "already_readable" });
    expect(await after.customerGroup.getMaster({ groupId })).toMatchObject({ canWrite: true, ownerUserId: to.id });
    await after.customerGroup.updateMaster({ groupId, name: group.name, industry: "制造" });
    expect(sqlite.prepare("SELECT owner_user_id FROM projects WHERE id=?").pluck().get(project.id)).toBe(from.id);
  });

  it("rechecks a first visit added after search before creating a pending request", async () => {
    const visitor = callerFor(createUser("user", "visitor"));
    const other = createUser("user", "other");
    const outsider = callerFor(other);
    const group = await outsider.customerGroup.create({ name: "合成拜访客户" });
    const result = await visitor.accessRequest.searchTargets({ objectType: "customer", keyword: group.name });
    expect(result.items).toMatchObject([{ id: group.id, canApply: true }]);
    const input = { objectType: "customer" as const, objectId: group.id, reason: "交接" };

    await visitor.customer.create({
      name: group.name, slug: "visit-after-search", industry: "制造业", summary: "首次拜访", data: {},
    });
    expect(await visitor.accessRequest.submit(input)).toEqual({ status: "already_readable" });
    expect(sqlite.prepare("SELECT count(*) FROM access_requests").pluck().get()).toBe(0);
    expect(await visitor.customerGroup.getMaster({ groupId: group.id })).toMatchObject({ id: group.id });

    await expect(outsider.customerGroup.getMaster({ groupId: group.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const first = await outsider.accessRequest.submit(input);
    expect(first).toMatchObject({ status: "pending", created: true });
    expect(await outsider.accessRequest.submit(input)).toEqual({ ...first, created: false });
    expect(sqlite.prepare("SELECT applicant_id, object_id, status FROM access_requests").all())
      .toEqual([{ applicant_id: other.id, object_id: group.id, status: "pending" }]);
  });

  it("uses the session, preserves the first reason on retries and permits reapplication after rejection", async () => {
    const actor = createUser("user", "submitter");
    const api = callerFor(actor);
    const group = createGroup("合成申请客户");
    const input = { objectType: "customer" as const, objectId: group.id, reason: "  项目交接  " };
    const [first, retry] = await Promise.all([api.accessRequest.submit(input), api.accessRequest.submit(input)]);
    expect(first).toMatchObject({ status: "pending", created: true });
    expect(retry).toEqual({ ...first, created: false });
    expect(await api.accessRequest.submit({ ...input, reason: "重复提交" })).toEqual(retry);
    expect(sqlite.prepare("SELECT applicant_id, reason FROM access_requests").all())
      .toEqual([{ applicant_id: actor.id, reason: "项目交接" }]);
    sqlite.exec("UPDATE access_requests SET status='rejected'");
    const next = await api.accessRequest.submit(input);
    expect(next).toMatchObject({ created: true });
    expect(next).not.toEqual(first);
  });

  it("rechecks the exact project, membership, customer rights and actor at submit time", async () => {
    const owner = createUser("user", "holder");
    const actor = createUser("user", "reader");
    const api = callerFor(actor);
    const group = createGroup("合成申请");
    const project = db.insert(schema.projects).values({
      id: group.id, code: "FDE-2026-0300", customerGroupId: group.id, name: "独立项目",
      accessLevel: "restricted", ownerUserId: owner.id,
    }).returning().get();
    const customer = { objectType: "customer" as const, objectId: group.id, reason: "交接" };
    const input = { ...customer, objectType: "project" as const, code: project.code };
    const missing = { code: "NOT_FOUND" };
    await expect(api.accessRequest.submit({ ...input, code: "FDE-2026" })).rejects.toMatchObject(missing);
    await expect(api.accessRequest.submit({ ...input, objectId: 99 })).rejects.toMatchObject(missing);
    await expect(api.accessRequest.submit({ ...customer, objectId: 99 })).rejects.toMatchObject(missing);
    expect(await api.accessRequest.submit(input)).toMatchObject({ created: true });
    await expect(api.project.get({ projectId: project.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await api.accessRequest.submit(customer)).toMatchObject({ created: true });
    db.insert(schema.projectMembers).values({
      projectId: project.id, userId: actor.id, createdBy: owner.id, role: "member",
    }).run();
    const readable = { status: "already_readable" };
    expect(await api.accessRequest.submit(input)).toEqual(readable);
    db.insert(schema.customerMasterProfiles).values({ customerGroupId: group.id, initialFollowerUserId: actor.id }).run();
    expect(await api.accessRequest.submit(customer)).toEqual(readable);
    sqlite.exec("UPDATE projects SET access_level='confidential'");
    await expect(api.accessRequest.submit(input)).rejects.toMatchObject(missing);
    sqlite.exec("UPDATE projects SET status='deleted'");
    await expect(api.accessRequest.submit(input)).rejects.toMatchObject(missing);
    sqlite.prepare("UPDATE users SET status='disabled' WHERE id=?").run(actor.id);
    await expect(api.accessRequest.submit(customer)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(sqlite.prepare("SELECT count(*) FROM access_requests").pluck().get()).toBe(2);
  });

  it("rejects forged applicant fields and blank or oversized reasons before writing", async () => {
    const api = callerFor(createUser("user", "submitter"));
    const input = { objectType: "customer" as const, objectId: createGroup("申请校验").id, reason: "跟进" };
    for (const extra of [{ applicantId: 2 }, { reason: "  " }, { reason: "字".repeat(501) }]) {
      await expect(api.accessRequest.submit({ ...input, ...extra })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(sqlite.prepare("SELECT count(*) FROM access_requests").pluck().get()).toBe(0);
  });
});
