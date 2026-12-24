import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true, featureProjectPlan: true, featureProjectMemoryWrite: true } };
});
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(), sqlite = getSqliteClient();
beforeAll(async () => {
  for (const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema)))
    sqlite.exec(sql);
});
beforeEach(() => { sqlite.exec("SAVEPOINT task_order_test"); });
afterEach(() => { sqlite.exec("ROLLBACK TO task_order_test; RELEASE task_order_test"); });
afterAll(() => { sqlite.close(); });

async function fixture() {
  const user = (username: string) => db.insert(schema.users).values({
    username, passwordHash: "fixture-only", status: "approved",
  }).returning().get();
  const owner = user("owner"), member = user("member"), viewer = user("viewer"), outsider = user("outsider");
  const customer = db.insert(schema.customerGroups).values({ name: "合成客户", normalizedName: "fixture" }).returning().get();
  const project = (code: string) => db.insert(schema.projects).values({
    code, name: code, customerGroupId: customer.id, ownerUserId: owner.id, accessLevel: "restricted",
  }).returning().get().id;
  const projectId = project("P1"), otherProject = project("P2");
  for (const [account, role] of [[owner, "owner"], [member, "developer"], [viewer, "observer"]] as const)
    db.insert(schema.projectMembers).values({ projectId, userId: account.id, role, createdBy: owner.id }).run();
  const requirement = (code: string, pid = projectId) => db.insert(schema.requirements).values({
    projectId: pid, code, title: code, status: "confirmed", createdBy: owner.id,
  }).returning().get().id;
  const requirementId = requirement("R1"), other = requirement("R2"), foreign = requirement("R3", otherProject);
  const client = (actor: typeof owner) => appRouter.createCaller({
    req: new Request("http://isolated.test"), resHeaders: new Headers(), user: actor,
  }).projectPlan;
  const api = client(owner), edit = client(member), read = client(viewer), denied = client(outsider);
  const version = () => db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()!.version;
  const add = async (titles: string[], req = requirementId) => (await api.createTasks({
    projectId, expectedProjectVersion: version(), operationId: randomUUID(),
    tasks: titles.map(title => ({ title, requirementIds: [req], priority: "medium" as const, notes: "保留备注" })),
  })).map(t => t.id);
  const ids = await add(["A", "B", "C", "D"]), others = await add(["X", "Y"], other);
  const order = async (req = requirementId) => (await read.list({ projectId })).taskOrders[req];
  const input = async (taskIds: number[], req = requirementId) => ({
    projectId, requirementId: req, expectedActorId: owner.id, taskIds, expectedVersion: (await order(req)).version, operationId: randomUUID(),
  });
  return { api, edit, read, denied, member, viewer, outsider, projectId, requirementId, other, foreign, ids, others, version, add, order, input };
}

function snapshot() {
  return {
    projects: db.select().from(schema.projects).all(), tasks: db.select().from(schema.projectPlanItems).all(),
    links: db.select().from(schema.projectTaskRequirementLinks).all(), events: db.select().from(schema.projectEvents).all(),
    audit: db.select().from(schema.auditLogs).all(), outbox: db.select().from(schema.domainOutbox).all(),
  };
}

it("preserves task fields, other requirements and plan order through sort, append and deletion", async () => {
  const f = await fixture();
  const [a, b, c, d] = f.ids;
  const plan = await f.api.list({ projectId: f.projectId });
  const before = snapshot();
  expect((await f.order()).taskIds).toEqual(f.ids);
  await f.edit.reorderTasks({ ...await f.input(f.ids), expectedActorId: f.member.id });
  expect(snapshot()).toEqual(before);
  const independent = await f.input([...f.others].reverse(), f.other);
  await f.edit.reorderTasks({ ...await f.input([d, a, b, c]), expectedActorId: f.member.id });
  expect((await f.order()).taskIds).toEqual([d, a, b, c]);
  const changed = snapshot();
  expect(changed.tasks).toEqual(before.tasks);
  expect(changed.links).toEqual(before.links);
  expect(changed.audit.at(-1)).toMatchObject({ actorUserId: f.member.id, entityId: f.requirementId, action: "project_plan.tasks_reordered" });
  expect(changed.events.at(-1)?.occurredAt).toBeInstanceOf(Date);
  expect(changed.outbox).toHaveLength(before.outbox.length + 1);
  expect((await f.api.list({ projectId: f.projectId })).unassignedTasks).toEqual(plan.unassignedTasks);
  await f.api.reorderTasks(await f.input([d, b, c, a]));
  await f.edit.reorderTasks({ ...independent, expectedActorId: f.member.id });
  const stale = await f.input(f.ids);
  const [e] = await f.add(["E"]);
  await expect(f.edit.reorderTasks({ ...stale, expectedActorId: f.member.id })).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await f.order()).taskIds).toEqual([d, b, c, a, e]);
  const pending = await f.input([a, b, c, d, e]);
  const target = { taskId: b, projectId: f.projectId };
  await f.api.deleteTask({ ...target, ...await f.api.previewDeleteTask(target), operationId: randomUUID() });
  await expect(f.edit.reorderTasks({ ...pending, expectedActorId: f.member.id })).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await f.order()).taskIds).toEqual([d, c, a, e]);
  expect((await f.order(f.other)).taskIds).toEqual(independent.taskIds);
});

it("refuses unauthorized, duplicate, missing, foreign and ambiguous task links without side effects", async () => {
  const f = await fixture();
  const request = await f.input([...f.ids].reverse());
  const before = snapshot();
  await expect(f.read.reorderTasks({ ...request, expectedActorId: f.viewer.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(f.denied.reorderTasks({ ...request, expectedActorId: f.outsider.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(f.api.reorderTasks({ ...request, requirementId: f.foreign })).rejects.toMatchObject({ code: "NOT_FOUND" });
  for (const taskIds of [f.ids.slice(1), [f.ids[0], ...f.ids.slice(0, 3)], [f.others[0], ...f.ids.slice(1)]])
    await expect(f.api.reorderTasks({ ...request, taskIds })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(snapshot()).toEqual(before);
  db.insert(schema.projectTaskRequirementLinks).values({ projectId: f.projectId, taskId: f.ids[0],
    requirementId: f.other, createdBy: f.member.id }).run();
  await expect(f.api.reorderTasks(request)).rejects.toMatchObject({ code: "CONFLICT" });
});

it("serializes competing writes, replays lost responses and prevents stale ABA overwrites", async () => {
  const f = await fixture();
  const first = await f.input([...f.ids].reverse()), second = { ...await f.input([...f.ids.slice(1), f.ids[0]]), expectedActorId: f.member.id };
  const results = await Promise.allSettled([f.api.reorderTasks(first), f.edit.reorderTasks(second)]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  const winner = results[0].status === "fulfilled" ? f.api : f.edit;
  const request = results[0].status === "fulfilled" ? first : second;
  const before = snapshot();
  expect(await winner.reorderTasks(request)).toMatchObject({ superseded: false });
  await expect(winner.reorderTasks({ ...request, taskIds: f.ids })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(snapshot()).toEqual(before);
  await f.api.reorderTasks(await f.input(f.ids));
  await expect(f.edit.reorderTasks({ ...first, expectedActorId: f.member.id, operationId: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await winner.reorderTasks(request)).toMatchObject({ superseded: true });
  expect((await f.order()).taskIds).toEqual(f.ids);
});

it("detects moving out and back even when the task set is identical", async () => {
  const f = await fixture();
  await f.edit.reorderTasks({ ...await f.input([...f.ids].reverse()), expectedActorId: f.member.id });
  const stale = await f.input(f.ids);
  const taskId = f.ids[3];
  for (const [from, to] of [[f.requirementId, f.other], [f.other, f.requirementId]]) {
    const task = db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, taskId)).get()!;
    await f.edit.linkRequirement({ taskId, requirementId: to, previousRequirementId: from,
      operationId: randomUUID(), expectedVersion: task.version, expectedProjectVersion: f.version() });
  }
  expect((await f.order()).taskIds).toEqual([f.ids[2], f.ids[1], f.ids[0], taskId]);
  await expect(f.edit.reorderTasks({ ...stale, expectedActorId: f.member.id })).rejects.toMatchObject({ code: "CONFLICT" });
});

it("rolls back the entire write if the final outbox insert fails", async () => {
  const f = await fixture();
  const request = await f.input([...f.ids].reverse());
  const before = snapshot();
  sqlite.exec("CREATE TRIGGER fail_order BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  await expect(f.edit.reorderTasks({ ...request, expectedActorId: f.member.id })).rejects.toThrow();
  expect(snapshot()).toEqual(before);
  sqlite.exec("DROP TRIGGER fail_order");
  await f.edit.reorderTasks({ ...request, expectedActorId: f.member.id });
  expect((await f.order()).taskIds).toEqual(request.taskIds);
});

it("rejects a queued drop or retry after switching between two authorized editors without auditing the new actor", async () => {
  const f = await fixture();
  const first = await f.input([...f.ids].reverse());
  await f.api.reorderTasks(first);
  const queued = await f.input(f.ids);
  const before = snapshot();
  for (const request of [first, queued])
    await expect(f.edit.reorderTasks(request)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(snapshot()).toEqual(before);
  await f.edit.reorderTasks({ ...queued, expectedActorId: f.member.id, operationId: randomUUID() });
  expect(snapshot().audit.at(-1)?.actorUserId).toBe(f.member.id);
});

it("supersedes a lost receipt when the last task leaves and returns with the same visible order", async () => {
  const f = await fixture();
  const [a, b, c, d] = f.ids;
  const first = await f.input([d, a, b, c]);
  await f.api.reorderTasks(first);
  expect(await f.api.reorderTasks(first)).toMatchObject({ superseded: false });
  const queued = await f.input([c, d, a, b]);
  for (const [from, to] of [[f.requirementId, f.other], [f.other, f.requirementId]]) {
    const task = db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, c)).get()!;
    await f.edit.linkRequirement({ taskId: c, requirementId: to, previousRequirementId: from,
      operationId: randomUUID(), expectedVersion: task.version, expectedProjectVersion: f.version() });
  }
  const before = snapshot();
  expect(await f.api.reorderTasks(first)).toMatchObject({ superseded: true, taskIds: [d, a, b, c] });
  await expect(f.api.reorderTasks(queued)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(snapshot()).toEqual(before);
  expect(before.audit.filter(entry => entry.action === "project_plan.tasks_reordered")).toHaveLength(1);
});
