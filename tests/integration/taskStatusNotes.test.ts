import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      featureProjectSpace: true,
      featureProjectPlan: true,
      featureProjectMemoryWrite: true,
      featureProjectDelivery: true,
      featureProjectMemorySearch: true,
    },
  };
});

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(),
  sqlite = getSqliteClient();
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  for (const sql of await generateSQLiteMigration(
    empty,
    await generateSQLiteDrizzleJson(schema)
  ))
    sqlite.exec(sql);

});
beforeEach(() => {
  sqlite.exec("SAVEPOINT status_notes_test");
});
afterEach(() => {
  sqlite.exec("ROLLBACK TO status_notes_test; RELEASE status_notes_test");
});
afterAll(() => {
  sqlite.close();
});

function fixture() {
  const user = (username: string) => db.insert(schema.users).values({ username,
    passwordHash: "fixture-no-login", status: "approved" }).returning().get();
  const owner = user("owner"), member = user("member"), outsider = user("outsider");
  const customer = db.insert(schema.customerGroups).values({ name: "合成客户", normalizedName: "synthetic" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "PRJ-216", name: "合成项目",
    customerGroupId: customer.id, ownerUserId: owner.id }).returning().get();
  db.insert(schema.projectMembers).values({ projectId: project.id, userId: member.id,
    role: "developer", createdBy: owner.id }).run();
  const req = db.insert(schema.requirements).values({ projectId: project.id,
    code: "REQ-216", title: "合成需求", status: "confirmed", createdBy: owner.id }).returning().get();
  const client = (actor: typeof owner) => appRouter.createCaller({
    req: new Request("http://isolated.test"), resHeaders: new Headers(), user: actor });
  const api = client(owner), reader = client(member), denied = client(outsider);
  const version = () => db.select().from(schema.projects).where(eq(schema.projects.id, project.id)).get()!.version;
  const task = db.insert(schema.projectPlanItems).values({ projectId: project.id,
    code: "TSK-216", title: "合成任务", itemType: "task", ownerUserId: owner.id,
    notes: "原备注", createdBy: owner.id }).returning().get();
  db.insert(schema.projectTaskRequirementLinks).values({ projectId: project.id,
    taskId: task.id, requirementId: req.id, createdBy: owner.id }).run();
  const current = () => db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, task.id)).get()!;
  const ids = () => ({ expectedVersion: current().version, expectedProjectVersion: version() });
  const read = async () => {
    const plan = await reader.projectPlan.list({ projectId: project.id });
    return [...plan.phases.flatMap(p => p.tasks), ...plan.unassignedTasks].find(t => t.id === task.id)!;
  };
  const status = (value: "not_started" | "in_progress" | "blocked" | "done" | "cancelled", blockerNote: string | null = null) =>
    api.projectPlan.changeTaskStatus({ taskId: task.id, ...ids(), status: value, blockerNote });
  const notes = (value: string) => api.projectPlan.updateItem({ itemId: task.id, ...ids(), notes: value });
  return { api, reader, denied, task, project, ids, read, current, version, status, notes };
}

it("rejects blank blockers without changing state, versions or audit", async () => {
  const f = fixture(), before = f.current(), version = f.version();
  for (const reason of [null, "", "  \n\t　"]) {
    await expect(f.status("blocked", reason)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }
  expect(f.current()).toEqual(before);
  expect(f.version()).toBe(version);
  expect(db.select().from(schema.projectPlanItemEvents).all()).toEqual([]);
});

it("keeps notes isolated from status, blocker, ownership and dates", async () => {
  const f = fixture();
  await f.status("blocked", "  等待接口  ");
  const before = f.current();
  await f.notes("  独立备注  ");
  expect(await f.read()).toMatchObject({ status: "blocked", blockerNote: "等待接口", notes: "独立备注",
    ownerUserId: before.ownerUserId, plannedStartDate: before.plannedStartDate, plannedEndDate: before.plannedEndDate });
  await f.notes("字".repeat(5000));
  const latest = f.current();
  await expect(f.notes("字".repeat(5001))).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(f.current()).toEqual(latest);
});

it("reads status transitions across accounts and preserves blocked history", async () => {
  const f = fixture();
  for (const value of ["blocked", "in_progress", "done", "in_progress", "cancelled", "not_started"] as const) {
    await f.status(value, value === "blocked" ? "等待依赖" : null);
    expect(await f.read()).toMatchObject({ status: value, blockerNote: value === "blocked" ? "等待依赖" : null,
      notes: "原备注", version: f.current().version });
    const plan = await f.reader.projectPlan.list({ projectId: f.project.id });
    expect(plan.summary.completed).toBe(value === "done" ? 1 : 0);
  }
  const events = db.select().from(schema.projectPlanItemEvents).all();
  expect(events).toHaveLength(6);
  expect(events[0].newValueJson).toMatchObject({ status: "blocked", blockerNote: "等待依赖" });
});

it("denies outsiders and non-owner status writes", async () => {
  const f = fixture(), before = f.current();
  await expect(f.denied.projectPlan.updateItem({ itemId: f.task.id, ...f.ids(), notes: "越权" })).rejects.toThrow();
  await expect(f.reader.projectPlan.changeTaskStatus({ taskId: f.task.id, ...f.ids(), status: "done" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(f.current()).toEqual(before);
});

it("rejects stale task and project versions without overwriting newer values", async () => {
  const f = fixture(), old = f.ids();
  await f.notes("其他成员已保存");
  await expect(f.api.projectPlan.changeTaskStatus({ taskId: f.task.id, ...old, status: "done" })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.api.projectPlan.updateItem({ itemId: f.task.id, ...f.ids(), expectedVersion: old.expectedVersion, notes: "旧草稿" })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await f.read()).toMatchObject({ notes: "其他成员已保存", status: "not_started" });
});

it("rolls status and notes back if event persistence fails", async () => {
  const f = fixture(), before = f.current(), version = f.version();
  sqlite.exec("CREATE TRIGGER reject_task_event BEFORE INSERT ON project_plan_item_events BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
  await expect(f.status("blocked", "未保存原因")).rejects.toThrow();
  await expect(f.notes("未保存备注")).rejects.toThrow();
  expect(f.current()).toEqual(before);
  expect(f.version()).toBe(version);
});

it("readback observes committed values after the caller discards a successful response", async () => {
  const f = fixture(), old = f.ids();
  await f.status("blocked", "丢响应后回读"); // Deliberately discard the response; browser test aborts transport.
  expect(await f.read()).toMatchObject({ status: "blocked", blockerNote: "丢响应后回读", version: old.expectedVersion + 1 });
  await expect(f.api.projectPlan.changeTaskStatus({ taskId: f.task.id, ...old, status: "blocked", blockerNote: "丢响应后回读" })).rejects.toMatchObject({ code: "CONFLICT" });
  await f.notes("回读备注");
  expect(await f.read()).toMatchObject({ notes: "回读备注", status: "blocked", blockerNote: "丢响应后回读" });
  expect(db.select().from(schema.projectPlanItemEvents).all()).toHaveLength(2);
});
