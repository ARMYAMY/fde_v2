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
