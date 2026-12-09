import { beforeAll, beforeEach, afterEach, afterAll, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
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
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "risk-people.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { createReviewEntities } from "../../db/repositories/project-ai/reviewEntities";

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT risk_people"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO risk_people; RELEASE risk_people");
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
  const risk = db.insert(schema.projectRisks).values({ projectId: project.id, code: "RISK-001", description: "Synthetic risk", mitigation: "Keep response", likelihood: "high", ownerUserId: owner.id, createdBy: owner.id }).returning().get();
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
  const input = { riskId: risk.id, ownerUserId: member.id, collaboratorIds: [owner.id, collaborator.id], expectedVersion: 0 };
  const stored = () => ({ risk: db.select().from(schema.projectRisks).where(eq(schema.projectRisks.id, risk.id)).get(),
    people: db.select().from(schema.projectRiskCollaborators).all(),
    project: db.select().from(schema.projects).where(eq(schema.projects.id, project.id)).get(),
    events: db.select().from(schema.projectEvents).all(),
    audits: db.select().from(schema.auditLogs).all() });
  return { owner, member, collaborator, outsider, project, risk, client, manager, reader, input, stored };
}

describe("risk personnel through authenticated HTTP and real SQLite", () => {
  it("keeps disabled owners as history, excludes them from new assignments and replays an unassigned create", async () => {
    const f = await fixture();
    db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, f.outsider.id)).run();
    const admin = await f.client(f.outsider.id);
    await admin.userAdmin.disable.mutate({ id: f.owner.id });
    expect(db.select().from(schema.projectMembers).where(eq(schema.projectMembers.userId, f.owner.id)).get()?.leftAt).toBeNull();
    const roster = await admin.projectRisk.people.query({ projectId: f.project.id });
    expect(roster.eligible.map(person => person.userId)).not.toContain(f.owner.id);
    expect(roster.risks[0].ownerUserId).toBe(f.owner.id);
    const before = f.stored();
    const defaults = await admin.projectRisk.createDefaults.query({ projectId: f.project.id });
    expect(defaults).toEqual({ ownerUserId: null, expectedProjectVersion: before.project!.version });
    expect(f.stored()).toEqual(before);
    const input = { projectId: f.project.id, ...defaults,
      description: "Unassigned after owner disabled", operationId: randomUUID() };
    await expect(admin.projectRisk.create.mutate({ ...input, ownerUserId: f.owner.id }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(f.stored()).toEqual(before);
    const lost = await f.client(f.outsider.id, true);
    await expect(lost.projectRisk.create.mutate(input)).rejects.toThrow();
    const committed = f.stored();
    const created = await admin.projectRisk.create.mutate(input);
    expect(created.ownerUserId).toBeNull();
    expect(f.stored()).toEqual(committed);
    const rows = await f.reader.projectRisk.list.query({ projectId: f.project.id });
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.id === created.id)).toMatchObject({ ownerUserId: null, description: input.description });
    expect(rows.find(row => row.id === f.risk.id)?.ownerUserId).toBe(f.owner.id);
    await expect(admin.projectRisk.assignPeople.mutate({ riskId: created.id, expectedVersion: 0,
      ownerUserId: f.owner.id, collaboratorIds: [] })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(f.stored()).toEqual(committed);
  });

  it("lets a nonmember admin manage valid members without making that admin assignable", async () => {
    const f = await fixture();
    db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, f.outsider.id)).run();
    const admin = await f.client(f.outsider.id);
    const options = await admin.projectRisk.people.query({ projectId: f.project.id });
    expect(options.eligible.map(person => person.userId)).not.toContain(f.outsider.id);
    await admin.projectRisk.assignPeople.mutate(f.input);
    const saved = f.stored();
    await expect(admin.projectRisk.assignPeople.mutate({ ...f.input, expectedVersion: 1, ownerUserId: f.outsider.id }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(f.stored()).toEqual(saved);
    expect((await f.reader.projectRisk.people.query({ projectId: f.project.id })).risks[0])
      .toMatchObject({ ownerUserId: f.member.id, version: 1 });
  });

  it("rolls back collaborator promotion in the legacy owner entry when its outbox fails", async () => {
    const f = await fixture();
    await f.manager.projectRisk.assignPeople.mutate(f.input);
    const before = f.stored();
    const outbox = db.select().from(schema.domainOutbox).all();
    sqlite.exec("CREATE TEMP TRIGGER fail_owner_outbox BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    await expect(f.manager.projectRisk.update.mutate({ riskId: f.risk.id, expectedVersion: 1, ownerUserId: f.collaborator.id }))
      .rejects.toThrow();
    expect(f.stored()).toEqual(before);
    expect(db.select().from(schema.domainOutbox).all()).toEqual(outbox);
  });

  it("applies the same personnel invariants at the AI persistence boundary without removing collaborators", async () => {
    const f = await fixture();
    const fields = { description: "AI review", impact: null, likelihood: "high", mitigation: null,
      sourceDocumentId: null, ownerUserId: f.outsider.id };
    expect(() => db.transaction(tx => createReviewEntities(tx, f.project.id).createRisk({ ...fields, createdBy: f.owner.id })))
      .toThrow("有效成员");
    await f.manager.projectRisk.assignPeople.mutate(f.input);
    const before = f.stored();
    expect(() => db.transaction(tx => createReviewEntities(tx, f.project.id).updateRisk(f.risk.id,
      { ...fields, ownerUserId: f.collaborator.id }))).toThrow("不能同时");
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.owner.id)).run();
    expect(() => db.transaction(tx => createReviewEntities(tx, f.project.id).updateRisk(f.risk.id,
      { ...fields, ownerUserId: f.owner.id }))).toThrow();
    expect(f.stored()).toEqual(before);
  });
  it("validates the existing create/owner-update entry and keeps both roles exclusive", async () => {
    const f = await fixture();
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.outsider.id)).run();
    await expect(f.manager.projectRisk.create.mutate({ projectId: f.project.id, expectedProjectVersion: 0,
      description: "Rejected", ownerUserId: f.outsider.id })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await f.manager.projectRisk.assignPeople.mutate(f.input);
    await f.manager.projectRisk.update.mutate({ riskId: f.risk.id, expectedVersion: 1, ownerUserId: f.collaborator.id });
    expect(f.stored().risk?.ownerUserId).toBe(f.collaborator.id);
    expect(f.stored().people.map(p => p.userId)).toEqual([f.owner.id]);
    expect(f.stored().audits.at(-1)).toMatchObject({
      beforeJson: expect.objectContaining({ collaboratorIds: f.input.collaboratorIds }),
      afterJson: expect.objectContaining({ collaboratorIds: [f.owner.id] }),
    });
    const before = f.stored();
    await expect(f.manager.projectRisk.update.mutate({ riskId: f.risk.id, expectedVersion: 1, ownerUserId: f.owner.id }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(f.stored()).toEqual(before);
  });
  it("reads legacy risks with no collaborators, deduplicates and shares an atomic roster", async () => {
    const f = await fixture();
    expect((await f.reader.projectRisk.people.query({ projectId: f.project.id })).risks[0].collaborators).toEqual([]);
    await f.manager.projectRisk.assignPeople.mutate({ ...f.input, collaboratorIds: [...f.input.collaboratorIds, f.owner.id] });
    const roster = (await f.reader.projectRisk.people.query({ projectId: f.project.id })).risks[0];
    expect(roster).toMatchObject({ ownerUserId: f.member.id, version: 1 });
    expect(roster.collaborators.map(p => p.userId)).toEqual(f.input.collaboratorIds);
    expect(f.stored().risk).toMatchObject({ description: "Synthetic risk", likelihood: "high", mitigation: "Keep response", status: "open" });
    expect(f.stored().audits).toEqual([expect.objectContaining({
      beforeJson: { ownerUserId: f.owner.id, collaboratorIds: [] },
      afterJson: { ownerUserId: f.member.id, collaboratorIds: f.input.collaboratorIds },
    })]);
    await f.manager.projectRisk.assignPeople.mutate({ ...f.input, ownerUserId: null, collaboratorIds: [], expectedVersion: 1 });
    expect(f.stored().people).toEqual([]);
    expect(f.stored().risk?.ownerUserId).toBeNull();
    expect(f.stored().audits).toHaveLength(2);
  });

  it("rejects forged roles, nonmembers and invalid accounts without partial writes", async () => {
    const f = await fixture();
    for (const collaboratorIds of [[f.member.id], [f.outsider.id], [999999]]) {
      const before = f.stored();
      await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, collaboratorIds }))
        .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
      expect(f.stored()).toEqual(before);
    }
    await f.manager.projectRisk.people.query({ projectId: f.project.id });
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, f.collaborator.id)).run();
    const before = f.stored();
    await expect(f.manager.projectRisk.assignPeople.mutate(f.input)).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.member.id)).run();
    await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, collaboratorIds: [] }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(f.stored()).toEqual(before);
  });

  it("preserves historical roles and provenance, permits removal but rejects promotion and re-addition", async () => {
    const f = await fixture();
    await f.manager.projectRisk.assignPeople.mutate(f.input);
    const original = f.stored().people;
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.collaborator.id)).run();
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, f.member.id)).run();
    await f.manager.projectRisk.assignPeople.mutate({ ...f.input, expectedVersion: 1 });
    expect(f.stored().people).toEqual(original);
    await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, expectedVersion: 2,
      ownerUserId: f.collaborator.id, collaboratorIds: [] })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await f.manager.projectRisk.assignPeople.mutate({ ...f.input, expectedVersion: 2, ownerUserId: f.owner.id, collaboratorIds: [] });
    await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, expectedVersion: 3 }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(f.stored().audits).toHaveLength(3);
  });

  it("assignment grants neither management nor project read rights", async () => {
    const f = await fixture();
    await f.manager.projectRisk.assignPeople.mutate(f.input);
    const before = f.stored();
    for (const userId of [f.member.id, f.collaborator.id, f.outsider.id]) {
      const client = await f.client(userId);
      await expect(client.projectRisk.assignPeople.mutate({ ...f.input, expectedVersion: 1 }))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    }
    expect(f.stored()).toEqual(before);
    db.update(schema.projects).set({ accessLevel: "confidential" }).where(eq(schema.projects.id, f.project.id)).run();
    db.update(schema.projectMembers).set({ canViewConfidential: 0 }).where(eq(schema.projectMembers.userId, f.collaborator.id)).run();
    const collaboratorClient = await f.client(f.collaborator.id);
    await expect(collaboratorClient.projectRisk.people.query({ projectId: f.project.id }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });

  it.each(["audit_logs", "domain_outbox", "project_risk_collaborators"])("rolls back both roles and all metadata on %s failure", async table => {
    const f = await fixture();
    const before = f.stored();
    sqlite.exec(`CREATE TEMP TRIGGER fail_risk_people BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
    await expect(f.manager.projectRisk.assignPeople.mutate(f.input)).rejects.toThrow();
    expect(f.stored()).toEqual(before);
    expect(db.select().from(schema.domainOutbox).all()).toEqual([]);
  });

  it("rejects stale submissions after a competing save and keeps the winner intact", async () => {
    const f = await fixture();
    const outcomes = await Promise.allSettled([
      f.manager.projectRisk.assignPeople.mutate(f.input),
      f.manager.projectRisk.assignPeople.mutate({ ...f.input, ownerUserId: null, collaboratorIds: [] }),
    ]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find(outcome => outcome.status === "rejected")).toMatchObject({ reason: { data: { code: "CONFLICT" } } });
    expect(f.stored().risk?.version).toBe(1);
    expect(f.stored().audits).toHaveLength(1);
  });

  it("recovers the committed roster after response loss without repeating side effects", async () => {
    const f = await fixture();
    const lost = await f.client(f.owner.id, true);
    await expect(lost.projectRisk.assignPeople.mutate(f.input)).rejects.toThrow();
    const roster = (await f.reader.projectRisk.people.query({ projectId: f.project.id })).risks[0];
    expect(roster.ownerUserId).toBe(f.member.id);
    expect(roster.collaborators.map(person => person.userId)).toEqual(f.input.collaboratorIds);
    const saved = f.stored();
    await expect(f.manager.projectRisk.assignPeople.mutate(f.input)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(f.stored()).toEqual(saved);
  });

  it("validates input shapes and rejects nonexistent risks", async () => {
    const f = await fixture();
    await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, riskId: 999999 }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, collaboratorIds: [-1] }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(f.manager.projectRisk.assignPeople.mutate({ ...f.input, description: "injected" } as typeof f.input))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
  });

  it("applies the dedicated SQL twice without losing risk or historical assignment data", async () => {
    const f = await fixture();
    sqlite.exec("DROP TABLE project_risk_collaborators");
    const ddl = readFileSync("db/bootstrap/risk-collaborators.sql", "utf8");
    sqlite.exec(ddl);
    await f.manager.projectRisk.assignPeople.mutate(f.input);
    const before = f.stored();
    sqlite.exec(ddl);
    expect(f.stored()).toEqual(before);
    expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
