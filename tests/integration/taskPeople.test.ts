import { beforeAll, beforeEach, afterEach, afterAll, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";

// Bind only the connection to a dedicated real SQLite file; HTTP, SQL and transactions stay real.
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "task-people.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import * as projectRepository from "../../api/repositories/projectRepository";

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT task_people"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO task_people; RELEASE task_people");
});
afterAll(() => sqlite.close());

async function fixture() {
  const people = ["owner", "member", "collaborator", "outsider"].map(username =>
    db.insert(schema.users).values({ username, passwordHash: "synthetic-unused-hash", role: "user", status: "approved" }).returning().get());
  const [owner, member, collaborator, outsider] = people;
  const group = db.insert(schema.customerGroups).values({ name: "Synthetic", normalizedName: "synthetic" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "PEOPLE", name: "Synthetic people", customerGroupId: group.id, ownerUserId: owner.id }).returning().get();
  for (const person of [owner, member, collaborator])
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: person.id, role: person.id === owner.id ? "owner" : "developer", createdBy: owner.id }).run();
  const task = db.insert(schema.projectPlanItems).values({ projectId: project.id, itemType: "task", code: "TASK-001", title: "Synthetic task", ownerUserId: owner.id, createdBy: owner.id }).returning().get();
  async function client(userId: number, loseResponse = false) {
    const token = await issueAccessToken(userId, 0);
    return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
      url: "http://fixture.invalid/api/trpc", transformer: superjson,
      headers: { Authorization: `Bearer ${token}` },
      fetch: async (input, init) => {
        const response = await app.fetch(new Request(String(input), init));
        if (loseResponse) throw Error("Synthetic lost response");
        return response;
      },
    })] });
  }
  const manager = await client(owner.id), reader = await client(member.id);
  const input = { taskId: task.id, ownerUserId: member.id, collaboratorIds: [owner.id, collaborator.id], expectedVersion: 0, expectedProjectVersion: 0 };
  const stored = () => ({ task: db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, task.id)).get(),
    people: db.select().from(schema.projectTaskCollaborators).all(),
    project: db.select().from(schema.projects).where(eq(schema.projects.id, project.id)).get(),
    events: db.select().from(schema.projectPlanItemEvents).all(),
    audits: db.select().from(schema.auditLogs).all() });
  return { owner, member, collaborator, outsider, project, task, client, manager, reader, input, stored };
}

describe("task people through authenticated HTTP", () => {
  it.each(["already-disabled", "disabled-after-read", "left-after-read"] as const)(
    "rejects confirm-and-create atomically when the task owner is %s", async change => {
      const f = await fixture();
      const requirement = db.insert(schema.requirements).values({ projectId: f.project.id,
        code: "REQ-001", title: "Synthetic draft", createdBy: f.owner.id }).returning().get();
      const state = () => ({ ...f.stored(), requirements: db.select().from(schema.requirements).all(),
        tasks: db.select().from(schema.projectPlanItems).all(),
        links: db.select().from(schema.projectTaskRequirementLinks).all(),
        timeline: db.select().from(schema.projectEvents).all(),
        outbox: db.select().from(schema.domainOutbox).all() });
      const invalidate = () => {
        if (change === "left-after-read")
          db.update(schema.projectMembers).set({ leftAt: new Date() })
            .where(eq(schema.projectMembers.userId, f.member.id)).run();
        else db.update(schema.users).set({ status: "disabled" })
          .where(eq(schema.users.id, f.member.id)).run();
      };
      if (change === "already-disabled") invalidate();
      else {
        // Real read and real DB mutation: simulate eligibility changing after the preflight read.
        const readMembers = projectRepository.listProjectMembers;
        vi.spyOn(projectRepository, "listProjectMembers").mockImplementationOnce(async projectId => {
          const members = await readMembers(projectId);
          invalidate();
          return members;
        });
      }
      const before = state();
      await expect(f.manager.requirement.confirmAndCreateTask.mutate({
        requirementId: requirement.id, expectedVersion: requirement.version,
        expectedProjectVersion: f.project.version, confirmationNote: "Synthetic confirmation",
        task: { title: "Rejected task", ownerUserId: f.member.id },
      })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
      expect(state()).toEqual(before);
      expect(state().requirements[0].status).toBe("proposed");
    }
  );

  it.each(["active", "unassigned"] as const)(
    "confirms and creates a task with an %s owner", async assignment => {
      const f = await fixture();
      const requirement = db.insert(schema.requirements).values({ projectId: f.project.id,
        code: "REQ-001", title: "Synthetic draft", createdBy: f.owner.id }).returning().get();
      const ownerUserId = assignment === "active" ? f.member.id : null;
      const result = await f.manager.requirement.confirmAndCreateTask.mutate({
        requirementId: requirement.id, expectedVersion: requirement.version,
        expectedProjectVersion: f.project.version, confirmationNote: "Synthetic confirmation",
        task: { title: "Confirmed task", ownerUserId },
      });
      expect(db.select().from(schema.requirements).where(eq(schema.requirements.id, requirement.id)).get())
        .toMatchObject({ status: "confirmed", version: 1 });
      expect(db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, result.taskId)).get())
        .toMatchObject({ projectId: f.project.id, ownerUserId });
      expect(db.select().from(schema.projectTaskRequirementLinks).all())
        .toEqual([expect.objectContaining({ taskId: result.taskId, requirementId: requirement.id })]);
    }
  );

  it("initializes the dedicated relation table twice without losing existing tasks or people", async () => {
    const f = await fixture();
    sqlite.exec("DROP TABLE project_task_collaborators");
    const sql = readFileSync("db/bootstrap/task-collaborators.sql", "utf8");
    sqlite.exec(sql);
    await f.manager.projectPlan.assignTask.mutate(f.input);
    const before = f.stored();
    sqlite.exec(sql);
    expect(f.stored()).toEqual(before);
    expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(sqlite.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });

  it("reads old tasks as empty, saves once, deduplicates and shares the roster", async () => {
    const f = await fixture();
    expect((await f.reader.projectPlan.list.query({ projectId: f.project.id })).unassignedTasks[0].collaborators).toEqual([]);
    await f.manager.projectPlan.assignTask.mutate({ ...f.input, collaboratorIds: [...f.input.collaboratorIds, f.owner.id] });
    const task = (await f.reader.projectPlan.list.query({ projectId: f.project.id })).unassignedTasks[0];
    expect(task.ownerUserId).toBe(f.member.id);
    expect(task.collaborators.map(person => person.userId)).toEqual(f.input.collaboratorIds);
    expect(f.stored().events[0]).toMatchObject({ createdBy: f.owner.id,
      oldValueJson: { ownerUserId: f.owner.id, collaboratorIds: [] },
      newValueJson: { ownerUserId: f.member.id, collaboratorIds: f.input.collaboratorIds } });
    // Older callers omit the new field and preserve the stored list.
    await f.manager.projectPlan.assignTask.mutate({ taskId: f.task.id, ownerUserId: null, expectedVersion: 1, expectedProjectVersion: 1 });
    expect(f.stored().people).toHaveLength(2);
    await f.manager.projectPlan.assignTask.mutate({ ...f.input, ownerUserId: null, collaboratorIds: [f.collaborator.id], expectedVersion: 2, expectedProjectVersion: 2 });
    expect(f.stored().people.map(person => person.userId)).toEqual([f.collaborator.id]);
    await f.manager.projectPlan.assignTask.mutate({ ...f.input, ownerUserId: null, collaboratorIds: [], expectedVersion: 3, expectedProjectVersion: 3 });
    expect(f.stored().people).toEqual([]);
  });

  it("rejects unauthorized, duplicate-role, external and newly ineligible members atomically", async () => {
    const f = await fixture();
    const before = f.stored();
    await expect(f.reader.projectPlan.assignTask.mutate(f.input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    for (const collaboratorIds of [[f.member.id], [f.outsider.id], [999999]]) {
      await expect(f.manager.projectPlan.assignTask.mutate({ ...f.input, collaboratorIds })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    }
    expect(f.stored()).toEqual(before);
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, f.collaborator.id)).run();
    await expect(f.manager.projectPlan.assignTask.mutate(f.input)).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.member.id)).run();
    await expect(f.manager.projectPlan.assignTask.mutate({ ...f.input, collaboratorIds: [] })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(f.stored()).toEqual(before);
  });

  it("rolls back both roles, versions and events on audit failure or stale versions", async () => {
    const f = await fixture();
    await f.manager.projectPlan.assignTask.mutate(f.input);
    const before = f.stored();
    await expect(f.manager.projectPlan.assignTask.mutate(f.input)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    sqlite.exec("CREATE TEMP TRIGGER fail_people_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END");
    await expect(f.manager.projectPlan.assignTask.mutate({ ...f.input, ownerUserId: null, collaboratorIds: [], expectedVersion: 1, expectedProjectVersion: 1 })).rejects.toThrow();
    expect(f.stored()).toEqual(before);
  });

  it("reads the committed whole roster after a lost response and rejects replay", async () => {
    const f = await fixture();
    const lost = await f.client(f.owner.id, true);
    await expect(lost.projectPlan.assignTask.mutate(f.input)).rejects.toThrow();
    const saved = (await f.reader.projectPlan.list.query({ projectId: f.project.id })).unassignedTasks[0];
    expect(saved).toMatchObject({ ownerUserId: f.member.id, version: 1 });
    expect(saved.collaborators.map(person => person.userId)).toEqual(f.input.collaboratorIds);
    await expect(f.manager.projectPlan.assignTask.mutate(f.input)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(f.stored().events).toHaveLength(1);
  });
});
