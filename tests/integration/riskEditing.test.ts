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
  return { owner, member, project, api, memberApi, version, client };
}

it("allows a nonmember administrator to create for a project member and replay once, without relaxing owner validation", async () => {
  const f = fixture();
  const admin = db.insert(schema.users).values({ username: "admin", passwordHash: "fixture-no-login", status: "approved", role: "admin" }).returning().get();
  const api = f.client(admin);
  const input = { projectId: f.project.id, expectedProjectVersion: f.version(), description: "管理员风险", ownerUserId: f.owner.id, operationId: randomUUID() };
  await expect(api.projectRisk.create({ ...input, ownerUserId: admin.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const created = await api.projectRisk.create(input);
  const counts = () => [schema.projectRisks, schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(table => db.select().from(table).all().length);
  const committed = counts();
  expect((await api.projectRisk.create(input)).id).toBe(created.id);
  expect(counts()).toEqual(committed);
  expect((await f.api.projectRisk.list({ projectId: f.project.id }))[0]).toMatchObject({ id: created.id, ownerUserId: f.owner.id, createdBy: admin.id });
});

it("selects creation defaults from approved active members while preserving disabled historical membership", async () => {
  const f = fixture();
  const admin = db.insert(schema.users).values({ username: "default-admin", passwordHash: "fixture-no-login", status: "approved", role: "admin" }).returning().get();
  const api = f.client(admin);
  const input = { projectId: f.project.id };
  expect((await api.projectRisk.createDefaults(input)).ownerUserId).toBe(f.owner.id);
  expect((await f.memberApi.projectRisk.createDefaults(input)).ownerUserId).toBe(f.member.id);
  await api.userAdmin.disable({ id: f.owner.id });
  expect((await api.project.get(input)).members.some(member => member.userId === f.owner.id)).toBe(true);
  const counts = () => [schema.projectRisks, schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(table => db.select().from(table).all().length);
  const beforeRead = counts();
  const defaults = await api.projectRisk.createDefaults(input);
  expect(defaults).toEqual({ ownerUserId: null, expectedProjectVersion: f.version() });
  expect(counts()).toEqual(beforeRead);
  const request = { ...input, ...defaults, operationId: randomUUID(), description: "停用负责人后的新风险" };
  const row = await api.projectRisk.create(request);
  await api.userAdmin.enable({ id: f.owner.id });
  expect((await api.projectRisk.createDefaults(input)).ownerUserId).toBe(f.owner.id);
  expect((await api.projectRisk.create(request))).toMatchObject({ id: row.id, ownerUserId: null });
  expect(db.select().from(schema.projectRisks).all()).toHaveLength(1);
  db.update(schema.projectMembers).set({ role: "observer" }).where(eq(schema.projectMembers.userId, f.member.id)).run();
  await expect(f.memberApi.projectRisk.createDefaults(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await api.userAdmin.disable({ id: f.member.id });
  await expect(f.memberApi.projectRisk.createDefaults(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("rolls back field/version/audit/outbox together when updating the event fails", async () => {
  const f = fixture();
  const row = await f.api.projectRisk.create({ projectId: f.project.id, expectedProjectVersion: f.version(), description: "原内容", ownerUserId: f.owner.id });
  const counts = () => [schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(table => db.select().from(table).all().length);
  const committed = counts(), version = f.version();
  const input = { riskId: row.id, expectedVersion: row.version, description: "新内容", operationId: randomUUID() };
  sqlite.exec("CREATE TEMP TRIGGER fail_risk_update BEFORE INSERT ON project_events BEGIN SELECT RAISE(ABORT, 'synthetic update failure'); END");
  await expect(f.api.projectRisk.update(input)).rejects.toThrow();
  expect(counts()).toEqual(committed);
  expect(f.version()).toBe(version);
  expect((await f.api.projectRisk.list({ projectId: f.project.id }))[0]).toMatchObject({ description: "原内容", version: row.version });
  sqlite.exec("DROP TRIGGER fail_risk_update");
  expect((await f.api.projectRisk.update(input)).risk).toMatchObject({ description: "新内容", version: row.version + 1 });
});

it("replays creation and editing without repeating audit, preserves independent fields", async () => {
  const f = fixture();
  const input = {
    projectId: f.project.id,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
    description: "风险",
    ownerUserId: f.member.id,
    mitigation: "保留应对",
    likelihood: "high" as const,
  };
  const row = await f.api.projectRisk.create(input);
  const counts = () =>
    [
      schema.projectRisks,
      schema.projectEvents,
      schema.auditLogs,
      schema.domainOutbox,
    ].map(table => db.select().from(table).all().length);
  const before = counts();
  expect((await f.api.projectRisk.create(input)).id).toBe(row.id);
  expect(counts()).toEqual(before);
  const change = {
    riskId: row.id,
    expectedVersion: row.version,
    description: "更新",
    operationId: randomUUID(),
  };
  await f.memberApi.projectRisk.update(change);
  const edited = counts();
  await f.memberApi.projectRisk.update(change);
  expect(counts()).toEqual(edited);
  const current = (
    await f.api.projectRisk.list({ projectId: f.project.id })
  )[0];
  expect(current).toMatchObject({
    description: "更新",
    ownerUserId: f.member.id,
    mitigation: "保留应对",
    likelihood: "high",
  });
  await expect(
    f.api.projectRisk.update({
      ...change,
      operationId: randomUUID(),
      description: "过期",
    })
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    f.api.projectRisk.create({ ...input, description: "换内容" })
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

it("rejects blank/overlong/invalid fields, other members, and revoked replay without changing data", async () => {
  const f = fixture();
  const input = {
    projectId: f.project.id,
    expectedProjectVersion: f.version(),
    description: "风险",
    ownerUserId: f.owner.id,
    operationId: randomUUID(),
  };
  await expect(
    f.api.projectRisk.create({ ...input, description: "   " })
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    f.api.projectRisk.create({ ...input, description: "x".repeat(5001) })
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const row = await f.api.projectRisk.create(input);
  await expect(
    f.memberApi.projectRisk.update({
      riskId: row.id,
      expectedVersion: 0,
      description: "越权",
    })
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  db.update(schema.users)
    .set({ status: "rejected" })
    .where(eq(schema.users.id, f.owner.id))
    .run();
  await expect(f.api.projectRisk.create(input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(db.select().from(schema.projectRisks).all()).toHaveLength(1);
});

it("rolls back risk and receipt when the event insert fails; original request can safely retry", async () => {
  const f = fixture();
  const input = {
    projectId: f.project.id,
    expectedProjectVersion: f.version(),
    description: "事务",
    operationId: randomUUID(),
  };
  sqlite.exec(
    "CREATE TEMP TRIGGER fail_risk_event BEFORE INSERT ON project_events BEGIN SELECT RAISE(ABORT, 'synthetic event failure'); END"
  );
  await expect(f.api.projectRisk.create(input)).rejects.toThrow();
  expect(db.select().from(schema.projectRisks).all()).toHaveLength(0);
  expect(f.version()).toBe(input.expectedProjectVersion);
  sqlite.exec("DROP TRIGGER fail_risk_event");
  expect((await f.api.projectRisk.create(input)).description).toBe("事务");
});

// #255: same isolated fixtures and first-batch receipt/transaction mechanisms.
it("rejects blank closure and atomically saves status/measure without changing other fields", async () => {
  const f = fixture();
  const risk = await f.api.projectRisk.create({ projectId: f.project.id, expectedProjectVersion: f.version(), description: "状态样例", likelihood: "high", ownerUserId: f.member.id });
  const input = { riskId: risk.id, expectedVersion: risk.version, status: "closed" as const, operationId: randomUUID() };
  for (const note of [undefined, "", " \n\t "]) {
    await expect(f.api.projectRisk.changeStatus({ ...input, note })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }
  await expect(f.memberApi.projectRisk.changeStatus({ ...input, note: "有效应对" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  const before = [schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(t => db.select().from(t).all().length);
  const projectVersion = f.version();
  sqlite.exec("CREATE TEMP TRIGGER fail_risk_status BEFORE INSERT ON project_events BEGIN SELECT RAISE(ABORT, 'synthetic status failure'); END");
  await expect(f.api.projectRisk.changeStatus({ ...input, note: "有效应对" })).rejects.toThrow();
  expect((await f.api.projectRisk.list({ projectId: f.project.id }))[0]).toEqual(risk);
  expect(f.version()).toBe(projectVersion);
  expect([schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(t => db.select().from(t).all().length)).toEqual(before);
  sqlite.exec("DROP TRIGGER fail_risk_status");
  const { risk: closed } = await f.api.projectRisk.changeStatus({ ...input, note: "有效应对" });
  expect(closed).toMatchObject({ status: "closed", mitigation: "有效应对", description: risk.description, likelihood: "high", ownerUserId: f.member.id, version: risk.version + 1 });
  expect((await f.api.project.getOverview({ projectId: f.project.id })).counts.openRisks).toBe(0);
  await expect(f.memberApi.projectRisk.update({ riskId: risk.id, expectedVersion: closed.version, mitigation: "  " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const updated = await f.memberApi.projectRisk.update({ riskId: risk.id, expectedVersion: closed.version, mitigation: "独立应对更新" });
  expect(updated.risk).toMatchObject({ status: "closed", mitigation: "独立应对更新", description: risk.description, likelihood: "high", ownerUserId: f.member.id });
  await expect(f.api.projectRisk.changeStatus({ ...input, operationId: randomUUID(), status: "open" })).rejects.toMatchObject({ code: "CONFLICT" });
  const reopened = await f.api.projectRisk.changeStatus({ riskId: risk.id, expectedVersion: updated.risk.version, status: "mitigating", operationId: randomUUID() });
  expect(reopened.risk.mitigation).toBe("独立应对更新");
  expect((await f.api.project.getOverview({ projectId: f.project.id })).counts.openRisks).toBe(1);
  expect((await f.memberApi.projectRisk.list({ projectId: f.project.id }))[0]).toEqual(reopened.risk);
  expect((await f.api.project.get({ projectId: f.project.id })).project.status).toBe(f.project.status);
});

it("confirms the original status receipt after lost response without overwriting later changes", async () => {
  const f = fixture();
  const risk = await f.api.projectRisk.create({ projectId: f.project.id, expectedProjectVersion: f.version(), description: "回执样例", ownerUserId: f.member.id });
  const input = { riskId: risk.id, expectedVersion: risk.version, status: "closed" as const, note: "原措施", operationId: randomUUID() };
  const committed = await f.api.projectRisk.changeStatus(input); // caller discards this response
  const later = await f.memberApi.projectRisk.update({ riskId: risk.id, expectedVersion: committed.risk.version, mitigation: "他人后续措施", operationId: randomUUID() });
  const before = [schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(t => db.select().from(t).all().length);
  expect((await f.api.projectRisk.changeStatus(input)).risk).toEqual(later.risk);
  expect([schema.projectEvents, schema.auditLogs, schema.domainOutbox].map(t => db.select().from(t).all().length)).toEqual(before);
  await expect(f.api.projectRisk.changeStatus({ ...input, note: "篡改原提交" })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.api.projectRisk.changeStatus({ ...input, operationId: randomUUID(), note: "字".repeat(1001) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(f.memberApi.projectRisk.update({ riskId: risk.id, expectedVersion: later.risk.version, mitigation: "字".repeat(5001) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
});


it("keeps historical unknown states pending while allowing independent measures without expanding write enums", async () => {
  const f = fixture();
  const risk = await f.api.projectRisk.create({ projectId: f.project.id, expectedProjectVersion: f.version(), description: "旧状态风险", ownerUserId: f.member.id });
  db.update(schema.projectRisks).set({ status: "in_progress" }).where(eq(schema.projectRisks.id, risk.id)).run();
  expect((await f.api.project.getOverview({ projectId: f.project.id })).counts.openRisks).toBe(1);
  const updated = await f.memberApi.projectRisk.update({ riskId: risk.id, expectedVersion: risk.version, mitigation: "旧记录的应对" });
  expect(updated.risk).toMatchObject({ status: "in_progress", mitigation: "旧记录的应对", description: risk.description });
  // Runtime transport validation still rejects a value outside the public enum.
  await expect(f.api.projectRisk.changeStatus({ riskId: risk.id, expectedVersion: updated.risk.version, status: "in_progress" as "open" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await f.api.projectRisk.changeStatus({ riskId: risk.id, expectedVersion: updated.risk.version, status: "closed" });
  expect((await f.api.project.getOverview({ projectId: f.project.id })).counts.openRisks).toBe(0);
});
