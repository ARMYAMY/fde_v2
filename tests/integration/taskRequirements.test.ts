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
import { randomUUID } from "node:crypto";
import { assignTaskRequirement } from "../../db/repositories/project-plan/taskRequirement";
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
  sqlite.exec(`CREATE TABLE project_memory_search_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
    source_type TEXT NOT NULL, source_id INTEGER NOT NULL, title TEXT NOT NULL,
    content TEXT NOT NULL, raw_only INTEGER NOT NULL DEFAULT 0, content_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  )`);
  sqlite.exec(
    "CREATE VIRTUAL TABLE project_memory_search_fts USING fts5(title,content,tokenize='trigram')"
  );
});
beforeEach(() => {
  sqlite.exec("SAVEPOINT deletion_test");
});
afterEach(() => {
  sqlite.exec("ROLLBACK TO deletion_test; RELEASE deletion_test");
});
afterAll(() => {
  sqlite.close();
});

function fixture() {
  const user = (username: string) =>
    db
      .insert(schema.users)
      .values({
        username,
        passwordHash: "fixture-no-login",
        status: "approved",
      })
      .returning()
      .get();
  const owner = user("owner"),
    member = user("member");
  const customer = db
    .insert(schema.customerGroups)
    .values({ name: "合成客户", normalizedName: "synthetic" })
    .returning()
    .get();
  const project = db
    .insert(schema.projects)
    .values({
      code: "PRJ-1",
      name: "合成项目",
      customerGroupId: customer.id,
      ownerUserId: owner.id,
    })
    .returning()
    .get();
  for (const u of [owner, member])
    db.insert(schema.projectMembers)
      .values({
        projectId: project.id,
        userId: u.id,
        role: "developer",
        createdBy: owner.id,
      })
      .run();
  function requirement(code: string) {
    return db
      .insert(schema.requirements)
      .values({
        projectId: project.id,
        code,
        title: code,
        status: "confirmed",
        createdBy: owner.id,
      })
      .returning()
      .get();
  }
  const req = requirement("REQ-A"),
    other = requirement("REQ-B");
  const target = { requirementId: req.id, projectId: project.id };
  const client = (actor: typeof owner) =>
    appRouter.createCaller({
      req: new Request("http://isolated.test"),
      resHeaders: new Headers(),
      user: actor,
    });
  const api = client(owner),
    memberApi = client(member);
  const version = () =>
    db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, project.id))
      .get()!.version;
  const add = (title: string, ids = [req.id]) =>
    memberApi.projectPlan.createTasks({
      projectId: project.id,
      expectedProjectVersion: version(),
      tasks: [{ title, priority: "medium", requirementIds: ids }],
    });
  const preview = () => api.requirement.previewDelete(target);
  const remove = (confirmation: string) =>
    api.requirement.deleteWithTasks({ ...target, confirmation });
  return {
    owner,
    member,
    req,
    other,
    target,
    api,
    memberApi,
    version,
    add,
    preview,
    remove,
  };
}

it("replays a lost create response without duplicating tasks, links, audit or events", async () => {
  const f = fixture();
  const input = {
    projectId: f.target.projectId,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
    tasks: [
      {
        title: "可靠新增",
        priority: "medium" as const,
        requirementIds: [f.req.id],
      },
    ],
  };
  const first = await f.memberApi.projectPlan.createTasks(input); // response deliberately discarded by the caller
  const counts = () =>
    [
      schema.projectPlanItems,
      schema.projectTaskRequirementLinks,
      schema.auditLogs,
      schema.projectEvents,
      schema.domainOutbox,
    ].map(table => db.select().from(table).all().length);
  const before = counts();
  expect(await f.memberApi.projectPlan.createTasks(input)).toEqual(first);
  expect(counts()).toEqual(before);
  await expect(
    f.memberApi.projectPlan.createTasks({
      ...input,
      tasks: [{ ...input.tasks[0], title: "不同内容" }],
    })
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    (await f.api.projectPlan.list({ projectId: f.target.projectId }))
      .unassignedTasks[0].requirements[0].id
  ).toBe(f.req.id);
  // Replaying an older operation after unrelated changes still acknowledges it.
  await f.add("另一项任务");
  expect(await f.memberApi.projectPlan.createTasks(input)).toEqual(first);
});

it("serializes two creates using one project version and rolls back a failed batch", async () => {
  const f = fixture();
  const input = {
    projectId: f.target.projectId,
    expectedProjectVersion: f.version(),
    tasks: [
      {
        title: "竞争任务",
        priority: "medium" as const,
        requirementIds: [f.req.id],
      },
    ],
  };
  const results = await Promise.allSettled([
    f.memberApi.projectPlan.createTasks({
      ...input,
      operationId: randomUUID(),
    }),
    f.memberApi.projectPlan.createTasks({
      ...input,
      operationId: randomUUID(),
    }),
  ]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(
    1
  );
  expect(db.select().from(schema.projectPlanItems).all()).toHaveLength(1);
  const version = f.version();
  await expect(
    f.memberApi.projectPlan.createTasks({
      ...input,
      expectedProjectVersion: version,
      tasks: [...input.tasks, { ...input.tasks[0], requirementIds: [999999] }],
    })
  ).rejects.toThrow();
  expect(f.version()).toBe(version);
  expect(db.select().from(schema.projectPlanItems).all()).toHaveLength(1);
});

it("moves atomically, preserves all task fields and never replays over a later move", async () => {
  const f = fixture();
  const [task] = await f.add("保留字段");
  await f.api.projectPlan.assignTask({
    taskId: task.id,
    ownerUserId: f.member.id,
    collaboratorIds: [f.owner.id],
    expectedVersion: task.version,
    expectedProjectVersion: f.version(),
  });
  db.update(schema.projectPlanItems)
    .set({
      notes: "备注",
      plannedStartDate: "2026-12-01",
      plannedEndDate: "2026-12-02",
      ownerUserId: f.member.id,
      status: "in_progress",
      progress: 40,
    })
    .where(eq(schema.projectPlanItems.id, task.id))
    .run();
  const stored = () =>
    db
      .select()
      .from(schema.projectPlanItems)
      .where(eq(schema.projectPlanItems.id, task.id))
      .get()!;
  const before = stored();
  const input = {
    taskId: task.id,
    requirementId: f.other.id,
    previousRequirementId: f.req.id,
    expectedVersion: before.version,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
  };
  expect(await f.memberApi.projectPlan.linkRequirement(input)).toEqual({
    linked: true,
  });
  const after = stored();
  expect({
    ...after,
    version: before.version,
    updatedAt: before.updatedAt,
  }).toEqual(before);
  const reread = (await f.memberApi.projectPlan.list({ projectId: f.target.projectId }))
    .unassignedTasks.find(item => item.id === task.id)!;
  expect(reread).toMatchObject({
    ownerUserId: f.member.id,
    plannedStartDate: "2026-12-01",
    plannedEndDate: "2026-12-02",
    requirements: [{ id: f.other.id }],
  });
  expect(reread.collaborators.map(person => person.userId)).toEqual([f.owner.id]);
  await f.memberApi.projectPlan.linkRequirement({
    ...input,
    operationId: randomUUID(),
    requirementId: f.req.id,
    previousRequirementId: f.other.id,
    expectedVersion: after.version,
    expectedProjectVersion: f.version(),
  });
  const version = f.version();
  await f.memberApi.projectPlan.linkRequirement(input);
  expect(f.version()).toBe(version);
  expect(
    db.select().from(schema.projectTaskRequirementLinks).get()!.requirementId
  ).toBe(f.req.id);
  await expect(
    f.memberApi.projectPlan.linkRequirement({
      ...input,
      operationId: randomUUID(),
      expectedProjectVersion: version,
    })
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

it.each(["project_plan.tasks_created", "project_plan.requirement_linked"])(
  "rolls back %s and its receipt on outbox failure",
  async action => {
    const f = fixture();
    const [task] = await f.add("保留");
    const version = f.version();
    sqlite.exec(`CREATE TRIGGER task_fault BEFORE INSERT ON domain_outbox WHEN NEW.event_type='${action}'
    BEGIN SELECT RAISE(ABORT, 'synthetic task fault'); END`);
    const operationId = randomUUID();
    const attempt = () =>
      action.endsWith("tasks_created")
        ? f.memberApi.projectPlan.createTasks({
            projectId: f.target.projectId,
            expectedProjectVersion: version,
            operationId,
            tasks: [{ title: "回滚", requirementIds: [f.req.id] }],
          })
        : f.memberApi.projectPlan.linkRequirement({
            taskId: task.id,
            requirementId: f.other.id,
            previousRequirementId: f.req.id,
            expectedVersion: task.version,
            expectedProjectVersion: version,
            operationId,
          });
    await expect(attempt()).rejects.toThrow();
    expect(f.version()).toBe(version);
    expect(db.select().from(schema.projectPlanItems).all()).toHaveLength(1);
    expect(
      db.select().from(schema.projectTaskRequirementLinks).get()!.requirementId
    ).toBe(f.req.id);
    expect(
      db
        .select()
        .from(schema.projectEvents)
        .all()
        .some(row => row.uniqueKey.endsWith(operationId))
    ).toBe(false);
    sqlite.exec("DROP TRIGGER task_fault");
    await expect(attempt()).resolves.toBeDefined();
  }
);

it("denies invalid owners and checks revoked membership before replay", async () => {
  const f = fixture();
  for (const ids of [
    [],
    [f.req.id, f.other.id],
    [f.req.id, f.req.id],
    [999999],
  ])
    await expect(f.add("非法", ids)).rejects.toThrow();
  db.update(schema.requirements)
    .set({ status: "rejected" })
    .where(eq(schema.requirements.id, f.other.id))
    .run();
  await expect(f.add("失效", [f.other.id])).rejects.toThrow();
  const input = {
    projectId: f.target.projectId,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
    tasks: [{ title: "原请求", requirementIds: [f.req.id] }],
  };
  await f.memberApi.projectPlan.createTasks(input);
  db.update(schema.projectMembers)
    .set({ leftAt: new Date() })
    .where(eq(schema.projectMembers.userId, f.member.id))
    .run();
  await expect(
    f.memberApi.projectPlan.createTasks(input)
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it.each(["zero", "multiple", "foreign", "deleted"])(
  "repairs %s history only with a reviewed snapshot and durable audit",
  async kind => {
    const f = fixture();
    const [task] = await f.add("历史任务");
    if (kind === "zero")
      db.delete(schema.projectTaskRequirementLinks)
        .where(eq(schema.projectTaskRequirementLinks.taskId, task.id))
        .run();
    if (kind === "multiple")
      db.insert(schema.projectTaskRequirementLinks)
        .values({
          ...f.target,
          taskId: task.id,
          requirementId: f.other.id,
          createdBy: f.owner.id,
        })
        .run();
    if (kind === "deleted")
      db.update(schema.requirements)
        .set({ deletedAt: new Date() })
        .where(eq(schema.requirements.id, f.req.id))
        .run();
    if (kind === "foreign") {
      const source = db.select().from(schema.projects).get()!;
      const foreign = db
        .insert(schema.projects)
        .values({ ...source, id: undefined, code: "PRJ-FOREIGN" })
        .returning()
        .get();
      db.update(schema.requirements)
        .set({ projectId: foreign.id })
        .where(eq(schema.requirements.id, f.req.id))
        .run();
      await expect(f.add("跨项目", [f.req.id])).rejects.toThrow();
      expect(
        (await f.api.projectPlan.list({ projectId: f.target.projectId }))
          .unassignedTasks[0].requirements
      ).toEqual([]);
    }
    const state = await f.api.projectPlan.taskRequirementState({
      taskId: task.id,
    });
    expect(state.valid).toBe(false);
    const input = {
      taskId: task.id,
      requirementId: f.other.id,
      expectedVersion: task.version,
      expectedProjectVersion: f.version(),
      expectedFingerprint: state.fingerprint,
      reason: "负责人核对需求记录后明确归属",
      operationId: randomUUID(),
    };
    await expect(
      f.memberApi.projectPlan.repairTaskRequirement(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.api.projectPlan.repairTaskRequirement({
        ...input,
        expectedFingerprint: "0".repeat(64),
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await f.api.projectPlan.repairTaskRequirement(input)).toEqual({
      repaired: true,
    });
    expect(await f.api.projectPlan.repairTaskRequirement(input)).toEqual({
      repaired: true,
    });
    const links = db.select().from(schema.projectTaskRequirementLinks).all();
    expect(links).toHaveLength(1);
    expect(links[0].requirementId).toBe(f.other.id);
    const audit = db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, "project_plan.requirement_repaired"))
      .all();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorUserId: f.owner.id,
      afterJson: { requirementId: f.other.id, reason: input.reason },
    });
    expect(audit[0].beforeJson).toHaveProperty("links");
  }
);

it("does not delete a task after A to B reassignment when A is deleted", async () => {
  const f = fixture();
  const [task] = await f.add("已移走");
  await f.api.projectPlan.linkRequirement({
    taskId: task.id,
    requirementId: f.other.id,
    previousRequirementId: f.req.id,
    expectedVersion: task.version,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
  });
  expect(await f.remove((await f.preview()).confirmation)).toMatchObject({
    status: "deleted",
    taskCount: 0,
  });
  const plan = await f.memberApi.projectPlan.list({
    projectId: f.target.projectId,
  });
  expect(plan.unassignedTasks).toHaveLength(1);
  expect(plan.unassignedTasks[0].requirements[0].id).toBe(f.other.id);
});

it("keeps anomalous links intact when repair fails and rejects a disabled actor's replay", async () => {
  const f = fixture();
  const [task] = await f.add("异常回滚");
  db.insert(schema.projectTaskRequirementLinks)
    .values({
      ...f.target,
      taskId: task.id,
      requirementId: f.other.id,
      createdBy: f.owner.id,
    })
    .run();
  const state = await f.api.projectPlan.taskRequirementState({
    taskId: task.id,
  });
  const input = {
    taskId: task.id,
    requirementId: f.other.id,
    expectedVersion: task.version,
    expectedProjectVersion: f.version(),
    expectedFingerprint: state.fingerprint,
    reason: "明确归属",
    operationId: randomUUID(),
  };
  const before = db.select().from(schema.projectTaskRequirementLinks).all();
  await expect(
    f.api.projectPlan.repairTaskRequirement({ ...input, requirementId: 999999 })
  ).rejects.toThrow();
  expect(db.select().from(schema.projectTaskRequirementLinks).all()).toEqual(
    before
  );
  expect(
    await f.api.projectPlan.taskRequirementState({ taskId: task.id })
  ).toEqual(state);
  await f.api.projectPlan.repairTaskRequirement(input);
  db.update(schema.users)
    .set({ status: "disabled" })
    .where(eq(schema.users.id, f.owner.id))
    .run();
  await expect(
    f.api.projectPlan.repairTaskRequirement(input)
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("uses the AI repository's shared assignment rule without silently choosing among multiple owners", async () => {
  const f = fixture();
  const [task] = await f.add("AI 共用约束");
  const assign = (ids: number[]) =>
    db.transaction(tx =>
      assignTaskRequirement(
        tx,
        { projectId: f.target.projectId, taskId: task.id },
        ids,
        f.owner.id
      )
    );
  expect(assign([])).toBe(false); // AI update may keep an existing single owner.
  expect(() => assign([f.req.id, f.req.id])).toThrow();
  expect(() => assign([f.other.id])).toThrow(); // AI cannot silently move an existing task.
  db.delete(schema.projectTaskRequirementLinks)
    .where(eq(schema.projectTaskRequirementLinks.taskId, task.id))
    .run();
  expect(() => assign([])).toThrow();
  expect(() => assign([999999])).toThrow();
});
