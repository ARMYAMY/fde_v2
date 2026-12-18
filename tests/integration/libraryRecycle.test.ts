import { beforeAll, beforeEach, afterEach, afterAll, it, expect, vi } from "vitest";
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
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "library-recycle.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";




const db = getDb(), sqlite = getSqliteClient(), app = createApp();
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
  sqlite.exec(readFileSync("db/bootstrap/library-repositories.sql", "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT library_recycle"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO library_recycle; RELEASE library_recycle");
});
afterAll(() => sqlite.close());

async function fixture() {
  const people = ["owner", "member", "collaborator", "outsider"].map(username =>
    db.insert(schema.users).values({ username, passwordHash: "synthetic-unused-hash", role: "user", status: "approved" }).returning().get());
  const [owner, member, collaborator, outsider] = people;
  const group = db.insert(schema.customerGroups).values({ name: "Synthetic", normalizedName: "synthetic" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "PEOPLE", name: "Synthetic repositories", accessLevel: "restricted", customerGroupId: group.id, ownerUserId: owner.id }).returning().get();
  for (const person of [owner, member, collaborator])
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: person.id, role: person.id === owner.id ? "owner" : "developer", createdBy: owner.id }).run();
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

  const api = (await client(owner.id)).libraryRepositories;
  const input = { projectId: project.id, id: null, operationId: randomUUID(), expectedVersion: 0,
    name: "Example", url: "https://EXAMPLE.org:443/Team/App/", branch: "stable", maintainerId: member.id, description: "Synthetic" };
  return {api, client, owner, member, outsider, project, input};
}

function addDocument(project: typeof schema.projects.$inferSelect, actor: number, title = "计划说明") {
  return db.insert(schema.sourceDocuments).values({
    projectId: project.id, customerGroupId: project.customerGroupId, sourceType: "text",
    title, materialStage: "其他", contentText: "Synthetic original", occurredAt: new Date(), createdBy: actor,
  }).returning().get();
}

it("shares reversible file and repository transitions, identities, counts and operator history", async () => {
  const {api, client, owner, member, project, input} = await fixture();
  const writer = await client(owner.id), reader = await client(member.id);
  const scope = {projectId: project.id};
  const file = addDocument(project, owner.id);
  const repo = await api.save.mutate(input);
  const fileAction = {...scope, kind: "file" as const, action: "recycle" as const, id: String(file.id),
    expectedVersion: file.version, operationId: randomUUID()};
  const repoAction = {...fileAction, kind: "repository" as const, id: repo.id,
    expectedVersion: repo.version, operationId: randomUUID()};
  await expect((await client(owner.id, true)).libraryRecycle.change.mutate(fileAction)).rejects.toThrow();
  const removed = await writer.libraryRecycle.change.mutate(fileAction);
  expect(removed.version).toBe(file.version + 1);
  const removedRepo = await reader.libraryRecycle.change.mutate(repoAction);
  const list = await reader.libraryRecycle.list.query(scope);
  expect(list).toHaveLength(2);
  expect(list).toEqual(expect.arrayContaining([
    expect.objectContaining({kind:"file", id:String(file.id), name:file.title, version:removed.version, deletedBy:owner.id, deletedByName:owner.username, deletedAt:expect.stringMatching(/^\d{4}-/)}),
    expect.objectContaining({kind:"repository", id:repo.id, name:repo.name, deletedBy:member.id}),
  ]));
  expect(await reader.libraryRecycle.list.query({...scope, kind:"repository", search:"eXAm"})).toHaveLength(1);
  expect(await reader.libraryRecycle.list.query({...scope, kind:"file", search:"Example"})).toEqual([]);
  expect(await reader.libraryRepositories.list.query(scope)).toEqual([]);
  expect((await reader.projectMemory.listSources.query(scope)).counts.total).toBe(0);
  expect((await reader.projectMemory.listSources.query({...scope,includeArchived:true})).items).toEqual([]);
  const restoredFile = await reader.libraryRecycle.change.mutate({...fileAction, action:"restore",
    operationId:randomUUID(),expectedVersion:removed.version});
  await writer.libraryRecycle.change.mutate({...repoAction, action:"restore",
    operationId:randomUUID(),expectedVersion:removedRepo.version});
  expect(await reader.libraryRecycle.list.query(scope)).toEqual([]);
  expect(await reader.libraryRepositories.list.query(scope)).toEqual([expect.objectContaining({id:repo.id,url:repo.url,branch:repo.branch,maintainerId:repo.maintainerId})]);
  const sources = await reader.projectMemory.listSources.query(scope);
  expect(sources.counts).toMatchObject({total:1,stages:{"其他":1}});
  expect(sources.items).toEqual([expect.objectContaining({id:file.id,materialStage:file.materialStage,contentText:file.contentText,version:restoredFile.version})]);
  await expect(writer.libraryRecycle.change.mutate(fileAction)).rejects.toMatchObject({data:{code:"CONFLICT"}});
  expect(sqlite.prepare("SELECT count(*) AS n FROM project_events WHERE event_type='library_recycle'").get()).toEqual({n:4});
});

it("rechecks access, project scope, historical archive state, version and name before restoring", async () => {
  const {client, owner, member, outsider, project} = await fixture();
  const writer = await client(owner.id), other = await client(outsider.id);
  const file = addDocument(project, owner.id);
  const request = {projectId:project.id,kind:"file" as const,action:"recycle" as const,id:String(file.id),expectedVersion:0,operationId:randomUUID()};
  await expect(other.libraryRecycle.list.query(request)).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  await expect(other.libraryRecycle.change.mutate(request)).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  db.insert(schema.projectMembers).values({projectId:project.id,userId:outsider.id,role:"observer",createdBy:owner.id}).run();
  await expect(other.libraryRecycle.change.mutate(request)).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
  const second = db.insert(schema.projects).values({code:"OTHER",name:"Other",customerGroupId:project.customerGroupId,ownerUserId:owner.id}).returning().get();
  db.insert(schema.projectMembers).values({projectId:second.id,userId:owner.id,role:"owner",createdBy:owner.id}).run();
  await expect(writer.libraryRecycle.change.mutate({...request,projectId:second.id})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  const archived = addDocument(project,owner.id,"历史归档");
  db.update(schema.sourceDocuments).set({archivedAt:new Date()}).where(eq(schema.sourceDocuments.id,archived.id)).run();
  expect(await other.libraryRecycle.list.query(request)).toEqual([]);
  await expect(writer.libraryRecycle.change.mutate({...request,id:String(archived.id),action:"restore"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  const editor = await client(member.id);
  const edited = await editor.projectMemory.updateSourceMetadata.mutate({sourceDocumentId:file.id,title:"更新资料",
    expectedVersion:file.version,expectedProjectVersion:project.version});
  await expect(writer.libraryRecycle.change.mutate(request)).rejects.toMatchObject({data:{code:"CONFLICT"}});
  const recycle = {...request,expectedVersion:edited.version};
  const result = await writer.libraryRecycle.change.mutate(recycle);
  await expect(writer.libraryRecycle.change.mutate({...recycle,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  await expect(writer.libraryRecycle.change.mutate({...recycle,action:"restore"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  const replacement = addDocument(project,member.id,edited.title);
  const restore = {...request,action:"restore" as const,expectedVersion:result.version,operationId:randomUUID()};
  await expect(editor.libraryRecycle.change.mutate(restore)).rejects.toMatchObject({data:{code:"CONFLICT"}});
  expect((await editor.projectMemory.listSources.query(request)).items.map(row => row.id)).toEqual([replacement.id]);
  expect((await other.libraryRecycle.list.query(request)).map(row => row.id)).toEqual([String(file.id)]);
});

it("rolls back the record, project revision, audit and outbox together when receipt persistence fails", async () => {
  const {client, owner, project} = await fixture();
  const writer = await client(owner.id);
  const file = addDocument(project,owner.id);
  const input = {projectId:project.id,kind:"file" as const,id:String(file.id),action:"recycle" as const,
    expectedVersion:file.version,operationId:randomUUID()};
  sqlite.exec("CREATE TEMP TRIGGER reject_recycle BEFORE INSERT ON project_events WHEN NEW.event_type='library_recycle' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  await expect(writer.libraryRecycle.change.mutate(input)).rejects.toThrow();
  expect(db.select().from(schema.sourceDocuments).get()).toEqual(file);
  expect(db.select().from(schema.projects).get()).toEqual(project);
  expect(db.select().from(schema.auditLogs).all()).toEqual([]);
  expect(db.select().from(schema.domainOutbox).all()).toEqual([]);
  expect(db.select().from(schema.projectEvents).all()).toEqual([]);
  expect(await writer.libraryRecycle.list.query(input)).toEqual([]);
  sqlite.exec("DROP TRIGGER reject_recycle");
  expect(await writer.libraryRecycle.change.mutate(input)).toMatchObject({id:String(file.id),version:file.version+1});
});
