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
import { accessLifecycleSchema } from "@db/access-lifecycle-schema";
import { recordObjectChange } from "../application/access/lifecycle";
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

import { addQuoteMemory } from "../services/quoteAgentTools";
import { executeQuoteAiTask, prepareQuoteAiTaskSnapshot } from "../services/quoteAiTaskHandlers";
import { assertContractContribution, assertQuoteContribution } from "../services/quoteAccess";
import { migrateQuoteContractAiReviews } from "../services/quoteContractReviewSchema";
import { appRouter } from "../router";
import { quoteScope, contractScope, quoteProjectLinkScope } from "../repositories/accessScope";
import { loadQuoteAccess, assertQuoteReadable, assertContractReadable } from "../services/quoteAccess";
import { migrateQuoteContractSchema, quoteContracts } from "../services/quoteContractSchema";
import { buildContractAbility, buildQuoteAbility } from "../services/quoteAccessPolicy";
import { getDb, getSqliteClient } from "../queries/connection";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current))
    sqlite.exec(statement);
  sqlite.exec(accessRequestSchema);
  migrateQuoteContractSchema(sqlite);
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

describe("accessLifecycle", () => {
  beforeEach(() => { sqlite.exec(accessLifecycleSchema); });
  it("preserves customer decisions, cancels pending requests and requires an explicit review after recovery", async () => {
    const owner = createUser("user", "owner");
    const reviewer = callerFor(owner);
    const reader = callerFor(createUser("user", "reader"));
    const other = callerFor(createUser("user", "other"));
    const revoked = callerFor(createUser("user", "revoked"));
    const groupId = (await reviewer.customerGroup.createMaster({ name: "恢复客户" })).id;
    const key = { objectType: "customer" as const, objectId: groupId };
    const input = { ...key, reason: "查询" };
    const apply = async (api: typeof reader) => {
      const result = await api.accessRequest.submit(input);
      if (result.status !== "pending") throw Error("expected pending");
      return result.requestId;
    };
    const requestId = await apply(reader);
    const revokedId = await apply(revoked);
    const pendingId = await apply(other);
    for (const id of [requestId, revokedId]) {
      await reviewer.accessRequest.decide({ requestId: id, decision: "approved", note: "允许只读" });
    }
    const read = () => reader.customerGroup.getMaster({ groupId });
    expect(await read()).toMatchObject({ canWrite: false });
    const archive = () => reader.actionItem.confirmedArchive({ groupId });
    expect(await archive()).toMatchObject({ groupId, items: [] });
    const revoke = { requestId: revokedId, action: "revoke" as const };
    await expect(other.accessLifecycle.reviewGrant(revoke)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await reviewer.accessLifecycle.reviewGrant(revoke);
    await expect(revoked.customerGroup.getMaster({ groupId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(revoked.actionItem.confirmedArchive({ groupId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reviewer.accessLifecycle.reviewGrant(revoke)).rejects.toMatchObject({ code: "CONFLICT" });
    const before = sqlite.prepare("SELECT * FROM access_requests WHERE id=?").get(requestId);
    const deletion = recordObjectChange(owner.id, key, "deleted", null);
    expect(await read()).toBeNull();
    await expect(archive()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await reader.customerGroup.list()).some(g => g.id === groupId)).toBe(false);
    expect((await reader.customerGroup.directory()).some(g => g.id === groupId)).toBe(false);
    await expect(other.accessRequest.submit(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reviewer.accessRequest.decide({ requestId: pendingId, decision: "approved" })).rejects.toThrow();
    recordObjectChange(owner.id, key, "restored", deletion.eventId);
    expect((await reader.customerGroup.list()).find(g => g.id === groupId)).toEqual({ id: groupId, name: "恢复客户" });
    await expect(archive()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reviewer.accessLifecycle.reviewGrant({ requestId: revokedId, action: "reinstate" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    await reviewer.accessLifecycle.reviewGrant({ requestId, action: "reinstate" });
    expect(await archive()).toMatchObject({ groupId, items: [] });
    expect(await read()).toMatchObject({ canWrite: false });
    expect(sqlite.prepare("SELECT * FROM access_requests WHERE id=?").get(requestId)).toEqual(before);
    expect(sqlite.prepare("SELECT status FROM access_requests WHERE id=?").pluck().get(pendingId)).toBe("cancelled");
    expect(await apply(other)).not.toBe(pendingId);
    expect(await apply(revoked)).not.toBe(revokedId);
  });

  it("keeps membership independent of revocation and rolls back cancellation on failure", async () => {
    const owner = createUser("user", "leader");
    const reader = createUser("user", "participant");
    const reviewer = callerFor(owner);
    const api = callerFor(reader);
    const project = db.insert(schema.projects).values({ code: "P-11", name: "联合项目",
      ownerUserId: owner.id, customerGroupId: createGroup("组").id, accessLevel: "restricted" }).returning().get();
    const key = { objectType: "project" as const, objectId: project.id };
    const submit = () => api.accessRequest.submit({ ...key, code: project.code, reason: "申请" });
    const pending = await submit();
    if (pending.status !== "pending") throw Error("expected pending");
    const requestId = pending.requestId;
    await reviewer.accessRequest.decide({ requestId, decision: "approved" });
    const detail = () => api.project.get({ projectId: project.id });
    expect((await detail()).abilities.canEdit).toBe(false);
    sqlite.exec("CREATE TRIGGER fail_suspend BEFORE INSERT ON access_grant_events BEGIN SELECT RAISE(ABORT,'fixture'); END");
    expect(() => recordObjectChange(owner.id,key,"deleted",null)).toThrow("fixture");
    expect(sqlite.prepare("SELECT count(*) FROM access_object_events").pluck().get()).toBe(0);
    sqlite.exec("DROP TRIGGER fail_suspend");
    await reviewer.accessLifecycle.reviewGrant({ requestId, action: "revoke" });
    await expect(detail()).rejects.toMatchObject({ code: "NOT_FOUND" });
    const next = await submit();
    if (next.status !== "pending") throw Error("expected pending");
    await reviewer.accessRequest.decide({ requestId: next.requestId, decision: "approved" });
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: reader.id, createdBy: owner.id, role: "fde" }).run();
    await reviewer.accessLifecycle.reviewGrant({ requestId: next.requestId, action: "revoke" });
    expect((await detail()).abilities.canEdit).toBe(true);
  });

  it.each(["internal", "confidential"])("restores %s projects separately from membership, clearance and broad visibility", async level => {
    const owner = createUser("user", "manager");
    const reviewer = callerFor(owner);
    const member = createUser("user", "member");
    const other = callerFor(createUser("user", "other"));
    const admin = callerFor(createUser("admin", "admin"));
    const projectId = db.insert(schema.projects).values({ code: "P-12", name: "恢复项目",
      customerGroupId: createGroup("客户").id, ownerUserId: owner.id, accessLevel: level }).returning().get().id;
    const key = { objectType: "project" as const, objectId: projectId };
    const membershipId = db.insert(schema.projectMembers).values({ projectId, userId: member.id, role: "fde",
      createdBy: owner.id, canViewConfidential: 1 }).returning().get().id;
    db.insert(schema.projectMembers).values({ projectId, userId: owner.id, role: "fde",
      createdBy: owner.id, canViewConfidential: 1 }).run();
    const view = () => callerFor(member).project.get({ projectId });
    const deleted = recordObjectChange(owner.id,key,"deleted",null);
    await expect(view()).rejects.toMatchObject({ code: "NOT_FOUND" });
    const restorationId = recordObjectChange(owner.id,key,"restored",deleted.eventId).eventId;
    await expect(view()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.project.get({ projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const review = { membershipId, deletionId: deleted.eventId, restore: true, confirmConfidential: false };
    await expect(admin.accessLifecycle.reviewMembership(review)).rejects.toMatchObject({ code: "NOT_FOUND" });
    if (level === "confidential") {
      await expect(reviewer.accessLifecycle.reviewMembership(review)).rejects.toMatchObject({ code: "CONFLICT" });
    }
    await reviewer.accessLifecycle.reviewMembership({ ...review, confirmConfidential: level === "confidential" });
    expect((await view()).abilities.canEdit).toBe(true);
    const reopen = { projectId, restorationId };
    await expect(admin.accessLifecycle.reopenProject(reopen)).rejects.toMatchObject({ code: "NOT_FOUND" });
    if (level === "internal") {
      await reviewer.accessLifecycle.reopenProject(reopen);
      expect((await other.project.get({ projectId })).abilities.canEdit).toBe(false);
    }
    await expect(reviewer.accessLifecycle.reopenProject(reopen)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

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

describe("accessRequest.decide", () => {
  const hidden = { code: "NOT_FOUND" };
  const forbidden = { code: "FORBIDDEN" };
  const conflict = { code: "CONFLICT" };
  function pending(result: { status: string; requestId?: number }) {
    if (result.status !== "pending" || !result.requestId) throw Error("expected pending request");
    return result.requestId;
  }

  it("routes to the current owner, grants only customer reads and records the decision", async () => {
    const old = createUser("user", "old");
    const next = createUser("user", "next");
    const reader = createUser("user", "reader");
    const api = callerFor(reader);
    const from = callerFor(old);
    const group = await from.customerGroup.createMaster({ name: "审批客户" });
    const groupId = group.id;
    const visit = db.insert(schema.customers).values({ name: group.name, slug: "visit",
      customerGroupId: groupId, userId: old.id, data: {} }).returning().get();
    const item = db.insert(schema.stakeholders).values({ customerId: visit.id, role: "销售" }).returning().get();
    db.insert(schema.projects).values({ id: groupId, customerGroupId: groupId, name: "同号项目",
      code: "SAME-ID", ownerUserId: old.id, accessLevel: "restricted" }).run();
    const input = { objectType: "customer" as const, objectId: groupId, reason: "跟进" };
    const requestId = pending(await api.accessRequest.submit(input));
    const decision = { requestId, decision: "approved" as const, note: "  已核实  " };
    await expect(api.customerGroup.getMaster({ groupId })).rejects.toMatchObject(forbidden);
    await from.customerGroup.transferOwner({ groupId, expectedOwnerUserId: old.id, ownerUserId: next.id });
    await expect(from.accessRequest.decide(decision)).rejects.toMatchObject(hidden);
    await expect(api.accessRequest.decide(decision)).rejects.toMatchObject(hidden);
    await expect(callerFor(createUser("admin", "manager")).accessRequest.decide(decision)).rejects.toMatchObject(hidden);
    const reviewer = callerFor(next).accessRequest;
    const forged = { ...decision, processedBy: old.id };
    await expect(reviewer.decide(forged)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await reviewer.decide(decision);
    await expect(reviewer.decide(decision)).rejects.toMatchObject(conflict);
    expect(sqlite.prepare("SELECT status,processed_by,processed_at,decision_note FROM access_requests").get())
      .toEqual({ status: "approved", processed_by: next.id, processed_at: expect.any(Number), decision_note: "已核实" });
    const fresh = callerFor(reader);
    expect(await fresh.customerGroup.getMaster({ groupId })).toMatchObject({ canWrite: false, canTransferOwner: false });
    expect(await fresh.customer.getBySlug({ slug: visit.slug })).toMatchObject({ id: visit.id });
    expect((await fresh.customerGroup.directory())[0].visits).toHaveLength(1);
    expect((await fresh.accessRequest.searchTargets({ objectType: "customer", keyword: group.name })).items[0].canApply).toBe(false);
    expect(await fresh.accessRequest.submit(input)).toEqual({ status: "already_readable" });
    await expect(fresh.customerGroup.updateMaster({ groupId, name: "不能改名" })).rejects.toMatchObject(forbidden);
    await expect(fresh.stakeholder.delete({ id: item.id })).rejects.toMatchObject(forbidden);
    const stage = db.insert(schema.stages).values({ name: "初筛", order: 1, stageType: "opportunity" }).returning().get();
    const snapshot = () => ({
      group: db.select().from(schema.customerGroups).where(eq(schema.customerGroups.id, groupId)).get(),
      visit: db.select().from(schema.customers).where(eq(schema.customers.id, visit.id)).get(),
      stages: db.select().from(schema.customerStageHistory).all(),
      states: db.select().from(schema.businessStateHistory).all(),
    });
    const before = snapshot();
    await expect(fresh.customer.updateStage({ customerId: visit.id, stageId: stage.id })).rejects.toMatchObject(forbidden);
    await expect(fresh.customerGroup.setStage({ groupId, stageId: stage.id })).rejects.toMatchObject(forbidden);
    await expect(fresh.customerGroup.setBusinessState({ groupId, primaryBusinessState: "project" }))
      .rejects.toMatchObject(forbidden);
    await expect(fresh.customerGroup.convertToProject({ groupId })).rejects.toMatchObject(forbidden);
    expect(snapshot()).toEqual(before);
    await expect(fresh.project.get({ projectId: groupId })).rejects.toMatchObject(hidden);
    sqlite.prepare("UPDATE access_requests SET status='cancelled' WHERE id=?").run(requestId);
    await expect(fresh.customerGroup.getMaster({ groupId })).rejects.toMatchObject(forbidden);
  });

  it("requires a fallback reason and permits only one concurrent decision", async () => {
    const reviewer = callerFor(createUser("admin", "manager")).accessRequest;
    const api = callerFor(createUser("user", "reader"));
    const groupId = createGroup("历史客户").id;
    const requestId = pending(await api.accessRequest.submit({ objectType: "customer", objectId: groupId, reason: "协助" }));
    const approve = { requestId, decision: "approved" as const, note: "无登记负责人" };
    await expect(reviewer.decide({ ...approve, note: "  " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const results = await Promise.allSettled([reviewer.decide(approve), reviewer.decide({ ...approve, decision: "rejected" })]);
    expect(results.filter(row => row.status === "rejected")).toMatchObject([{ reason: conflict }]);
    const winner = results.find(row => row.status === "fulfilled");
    if (winner?.status !== "fulfilled") throw Error("missing decision");
    expect(sqlite.prepare("SELECT status FROM access_requests").pluck().get()).toBe(winner.value.status);
    const read = api.customerGroup.getMaster({ groupId });
    if (winner.value.status === "approved") expect(await read).toMatchObject({ canWrite: false });
    else await expect(read).rejects.toMatchObject(forbidden);
  });

  it("keeps an admin-approved unassigned customer read-only even on legacy visit creation", async () => {
    const reviewer = callerFor(createUser("admin", "manager"));
    const user = callerFor(createUser("user", "reader"));
    const group = createGroup("无主档负责人");
    const requestId = pending(await user.accessRequest.submit({ objectType: "customer", objectId: group.id, reason: "查询" }));
    await reviewer.accessRequest.decide({ requestId, decision: "approved", note: "管理员兜底" });
    await expect(user.customer.create({ name: group.name, slug: "legacy", data: {} })).rejects.toMatchObject(forbidden);
    await expect(user.customer.createFromPack({ name: group.name, customerGroupId: group.id, slug: "pack", data: {} }))
      .rejects.toMatchObject(forbidden);
    expect(await user.customerGroup.getMaster({ groupId: group.id })).toMatchObject({ canWrite: false, visits: [] });
  });

  it("blocks disabled applicants and self approval and permits a new request after rejection", async () => {
    const admin = callerFor(createUser("admin", "manager"));
    const reader = createUser("user", "reader");
    const api = callerFor(reader);
    const groupId = createGroup("交接").id;
    const input = { objectType: "customer" as const, objectId: groupId, reason: "交接" };
    const requestId = pending(await api.accessRequest.submit(input));
    const decision = { requestId, decision: "approved" as const, note: "兜底" };
    sqlite.prepare("UPDATE users SET status='disabled' WHERE id=?").run(reader.id);
    await expect(admin.accessRequest.decide(decision)).rejects.toMatchObject(conflict);
    await admin.accessRequest.decide({ ...decision, decision: "rejected" });
    sqlite.prepare("UPDATE users SET status='approved' WHERE id=?").run(reader.id);
    await expect(api.customerGroup.getMaster({ groupId })).rejects.toMatchObject(forbidden);
    const second = pending(await api.accessRequest.submit(input));
    expect(second).not.toBe(requestId);
    await admin.customerGroup.transferOwner({ groupId, expectedOwnerUserId: null, ownerUserId: reader.id });
    await expect(api.accessRequest.decide({ ...decision, requestId: second })).rejects.toMatchObject(forbidden);
    await expect(admin.accessRequest.decide({ ...decision, requestId: second })).rejects.toMatchObject(hidden);
  });

  it("keeps restricted project, quote and contract reads aligned without conferring write, membership or sibling access", async () => {
    const owner = createUser("user", "owner");
    const reader = createUser("user", "reader");
    const next = createUser("user", "successor");
    const group = createGroup("同一客户");
    const projects = ["P001", "P002"].map(code => db.insert(schema.projects).values({
      customerGroupId: group.id, code, name: code, accessLevel: "restricted", ownerUserId: owner.id,
    }).returning().get());
    const [target, other] = projects;
    for (const project of projects) {
      const quote = db.insert(schema.quotes).values({ quoteNo: project.code, projectId: project.id,
        ownerUserId: owner.id, title: project.code, customerName: group.name, createdBy: owner.id }).returning().get();
      sqlite.prepare(`INSERT INTO quote_contracts (id,contract_no,quote_id,quote_no,title,customer_name,
        content_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,'{}',?,1,1)`)
        .run(project.id, project.code, quote.id, quote.quoteNo, project.name, group.name, owner.id);
    }
    const quotes = () => db.select({ id: schema.quotes.projectId }).from(schema.quotes).where(quoteScope(reader)).all();
    const contracts = () => db.select({ id: quoteContracts.id }).from(quoteContracts).where(contractScope(reader)).all();
    const input = { objectType: "project" as const, objectId: target.id, code: target.code, reason: "协作" };
    const requestId = pending(await callerFor(reader).accessRequest.submit(input));
    const decision = { requestId, decision: "approved" as const };
    expect(quotes()).toEqual([]);
    expect(contracts()).toEqual([]);
    await expect(assertContractReadable(reader, target.id)).rejects.toMatchObject(hidden);
    db.update(schema.projects).set({ ownerUserId: next.id }).where(eq(schema.projects.id, target.id)).run();
    await expect(callerFor(owner).accessRequest.decide(decision)).rejects.toMatchObject(hidden);
    const approve = () => callerFor(next).accessRequest.decide(decision);
    sqlite.prepare("UPDATE projects SET access_level='confidential' WHERE id=?").run(target.id);
    await expect(approve()).rejects.toMatchObject(conflict);
    sqlite.prepare("UPDATE projects SET access_level='restricted',status='deleted' WHERE id=?").run(target.id);
    await expect(approve()).rejects.toMatchObject(hidden);
    sqlite.prepare("UPDATE projects SET status='active' WHERE id=?").run(target.id);
    await approve();
    const api = callerFor(reader);
    expect((await api.project.list({ limit: 30 })).items.map(p => p.id)).toEqual([target.id]);
    expect(await api.project.get({ projectId: target.id })).toMatchObject({ abilities: { canEdit: false, canManage: false } });
    expect(db.select().from(schema.projectMembers).all()).toEqual([]);
    expect(await api.accessRequest.submit(input)).toEqual({ status: "already_readable" });
    expect((await api.accessRequest.searchTargets({ objectType: "project", keyword: target.code })).items[0].canApply).toBe(false);
    await expect(api.project.get({ projectId: other.id })).rejects.toMatchObject(hidden);
    await expect(api.customerGroup.getMaster({ groupId: group.id })).rejects.toMatchObject(forbidden);
    await expect(api.project.update({ projectId: target.id, name: "修改", expectedVersion: 0 })).rejects.toMatchObject(forbidden);
    expect(quotes()).toEqual([{ id: target.id }]);
    expect(contracts()).toEqual([{ id: target.id }]);
    const quoteId = db.select().from(schema.quotes).where(eq(schema.quotes.projectId, target.id)).get()!.id;
    await assertQuoteReadable(reader, quoteId);
    await assertContractReadable(reader, target.id);
    migrateQuoteContractAiReviews(sqlite);
    const memory = { quoteId, kind: "feedback" as const, content: "仅供独立参与者填写" };
    await expect(api.quoteMemory.add(memory)).rejects.toMatchObject(forbidden);
    await expect(addQuoteMemory(reader, { ...memory, kind: "outcome" })).rejects.toMatchObject(forbidden);
    const review = { contractId: target.id, revisionNo: 0, editToken: "fixture" };
    await expect(api.quoteContract.aiReview({ contractId: target.id })).rejects.toMatchObject(forbidden);
    await expect(prepareQuoteAiTaskSnapshot("contractReview", review, reader.id)).rejects.toMatchObject(forbidden);
    await expect(executeQuoteAiTask("contractReview", review, reader.id, new AbortController().signal))
      .rejects.toMatchObject(forbidden);
    expect(sqlite.prepare("SELECT count(*) FROM quote_memory_notes").pluck().get()).toBe(0);
    expect(sqlite.prepare("SELECT count(*) FROM quote_contract_ai_reviews").pluck().get()).toBe(0);
    // A previous review by the same person must also survive a loss of contribution rights.
    sqlite.prepare(`INSERT INTO quote_contract_ai_reviews
      (contract_id,user_id,author_name,revision_no,edit_token,source,result_json,created_at,updated_at)
      VALUES (?,?,'原作者',0,'previous','rule','{}',1,1)`).run(target.id, reader.id);
    const reviews = () => sqlite.prepare("SELECT * FROM quote_contract_ai_reviews ORDER BY id").all();
    const previous = reviews();
    await expect(api.quoteContract.aiReview({ contractId: target.id })).rejects.toMatchObject(forbidden);
    await expect(executeQuoteAiTask("contractReview", review, reader.id, new AbortController().signal))
      .rejects.toMatchObject(forbidden);
    expect(reviews()).toEqual(previous);
    await assertQuoteContribution(owner, quoteId);
    await assertContractContribution(owner, target.id);
    sqlite.prepare("INSERT INTO user_permissions (user_id,permission,granted_by) VALUES (?, 'quote:approve',?)")
      .run(reader.id, owner.id);
    await assertQuoteContribution(reader, quoteId);
    await assertContractContribution(reader, target.id);
    sqlite.prepare("DELETE FROM user_permissions WHERE user_id=?").run(reader.id);
    await expect(assertContractReadable(reader, other.id)).rejects.toMatchObject(hidden);
    const access = await loadQuoteAccess(reader, quoteId);
    const q = buildQuoteAbility(reader, access.quote, access.projectContext, access.grants);
    const c = buildContractAbility(reader, access.quote, access.projectContext, access.grants);
    expect(q.can("read", "Quote") && c.can("read", "Contract")).toBe(true);
    expect(q.can("update", "Quote") || q.can("approve", "Quote") || q.can("export", "Quote")).toBe(false);
    expect(c.can("update", "Contract") || c.can("finalize", "Contract") || c.can("sign", "Contract")).toBe(false);
    expect(db.select().from(schema.projects).where(quoteProjectLinkScope(reader)).all()).toEqual([]);
    sqlite.prepare("UPDATE projects SET access_level='confidential' WHERE id=?").run(target.id);
    await expect(api.project.get({ projectId: target.id })).rejects.toMatchObject(hidden);
    expect(quotes()).toEqual([]);
    expect(contracts()).toEqual([]);
  });
});
