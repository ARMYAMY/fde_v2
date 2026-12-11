import { beforeAll, beforeEach, afterEach, afterAll, it, expect, vi } from "vitest";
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
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "library-metadata.sqlite"));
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
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT library_records"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO library_records; RELEASE library_records");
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

  const api = (await client(owner.id)).projectMemory;
  const source = db.insert(schema.sourceDocuments).values({projectId:project.id,customerGroupId:group.id,sourceType:"file",title:"Original.txt",originalFileName:"Original.txt",mimeType:"text/plain",storageKey:"synthetic/immutable.txt",fileSha256:"synthetic-hash",fileSize:12,summary:"unchanged",materialStage:null,occurredAt:new Date(),createdBy:owner.id}).returning().get();
  const input = {sourceDocumentId:source.id,expectedVersion:0,expectedProjectVersion:0};
  return {api,client,owner,member,outsider,project,source,input};
}
const snapshot = () => ({sources:db.select().from(schema.sourceDocuments).all(),projects:db.select().from(schema.projects).all(),events:db.select().from(schema.projectEvents).all(),audit:db.select().from(schema.auditLogs).all(),outbox:db.select().from(schema.domainOutbox).all()});
it("saves only requested fields and shares complete effective counts across accounts", async () => {
  const f=await fixture();
  for(let i=0;i<205;i++) db.insert(schema.sourceDocuments).values({projectId:f.project.id,customerGroupId:f.project.customerGroupId,sourceType:"note",title:`note ${i}`,occurredAt:new Date(),createdBy:f.owner.id,materialStage:"需求分析"}).run();
  db.insert(schema.sourceDocuments).values({projectId:f.project.id,customerGroupId:f.project.customerGroupId,sourceType:"note",title:"archived",occurredAt:new Date(),createdBy:f.owner.id,archivedAt:new Date()}).run();
  const changed=await f.api.updateSourceMetadata.mutate({...f.input,materialStage:"需求分析"});
  expect(changed).toEqual({...f.source,materialStage:"需求分析",version:1,updatedAt:expect.any(Date)});
  const other=(await f.client(f.member.id)).projectMemory;
  const list=await other.listSources.query({projectId:f.project.id});
  expect(list.items).toHaveLength(206);
  expect(list.counts).toMatchObject({total:206,stages:{"需求分析":206,"其他":0}});
  const renamed=await f.api.updateSourceMetadata.mutate({...f.input,expectedVersion:1,expectedProjectVersion:1,title:"  Renamed.TXT  "});
  expect(renamed.originalFileName).toBe(f.source.originalFileName);
  expect(renamed.storageKey).toBe(f.source.storageKey);
  expect(renamed.fileSha256).toBe(f.source.fileSha256);
  expect(renamed.createdBy).toBe(f.source.createdBy);
  expect(renamed.summary).toBe("unchanged");
  expect(renamed.title).toBe("Renamed.TXT");
});
it("rejects invalid names, stages, stale versions and duplicates but excludes itself", async () => {
  const f=await fixture(); const before=snapshot();
  for(const title of [" ","bad/name.txt","bad\\name.txt","bad\n.txt","x".repeat(201),"fake.pdf","name."])
    await expect(f.api.updateSourceMetadata.mutate({...f.input,title})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
  await expect(f.api.updateSourceMetadata.mutate({...f.input,materialStage:"invalid"})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
  expect(snapshot()).toEqual(before);
  await f.api.updateSourceMetadata.mutate({...f.input,title:" original.TXT "});
  await expect(f.api.updateSourceMetadata.mutate({...f.input,title:"stale.txt"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  db.insert(schema.sourceDocuments).values({projectId:f.project.id,customerGroupId:f.project.customerGroupId,sourceType:"file",title:"Second",originalFileName:"Second.txt",occurredAt:new Date(),createdBy:f.owner.id}).run();
  await expect(f.api.updateSourceMetadata.mutate({...f.input,expectedVersion:1,expectedProjectVersion:1,title:" SECOND.txt "})).rejects.toMatchObject({data:{code:"CONFLICT"}});
});
it("denies cross-project and observer writes and rolls back audit failures", async () => {
  const f=await fixture();
  const denied=(await f.client(f.outsider.id)).projectMemory;
  await expect(denied.listSources.query({projectId:f.project.id})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  await expect(denied.updateSourceMetadata.mutate({...f.input,materialStage:"其他"})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  db.insert(schema.projectMembers).values({projectId:f.project.id,userId:f.outsider.id,role:"observer",createdBy:f.owner.id}).run();
  await expect(denied.updateSourceMetadata.mutate({...f.input,title:"denied.txt"})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
  const before=snapshot();
  sqlite.exec("CREATE TEMP TRIGGER reject_metadata BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  await expect(f.api.updateSourceMetadata.mutate({...f.input,materialStage:"需求分析"})).rejects.toThrow();
  expect(snapshot()).toEqual(before);
});
it("reads a committed lost response and rejects a stale retry without duplicate side effects", async () => {
  const f=await fixture();
  await expect((await f.client(f.owner.id,true)).projectMemory.updateSourceMetadata.mutate({...f.input,title:"Saved.txt"})).rejects.toThrow();
  expect((await f.api.listSources.query({projectId:f.project.id})).items[0].title).toBe("Saved.txt");
  const before=snapshot();
  await expect(f.api.updateSourceMetadata.mutate({...f.input,title:"Saved.txt"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  expect(snapshot()).toEqual(before);
});

it("normalizes legacy categories without migration, excludes archives and retains legacy metadata patches", async () => {
  const f=await fixture();
  db.update(schema.sourceDocuments).set({materialStage:"legacy-stage"}).where(eq(schema.sourceDocuments.id,f.source.id)).run();
  expect((await f.api.listSources.query({projectId:f.project.id})).counts.stages["其他"]).toBe(1);
  expect(db.select().from(schema.sourceDocuments).get()?.materialStage).toBe("legacy-stage");
  const foreign=db.insert(schema.projects).values({code:"OTHER",customerGroupId:f.project.customerGroupId,name:"Another synthetic project",ownerUserId:f.owner.id}).returning().get();
  db.insert(schema.sourceDocuments).values({projectId:foreign.id,customerGroupId:foreign.customerGroupId,sourceType:"note",title:"Unique.txt",occurredAt:new Date(),createdBy:f.owner.id}).run();
  const occurredAt=new Date("2025-01-01T00:00:00Z");
  const updated=await f.api.updateSourceMetadata.mutate({...f.input,title:"Unique.txt",summary:null,occurredAt});
  expect(updated).toMatchObject({title:"Unique.txt",summary:null,occurredAt,materialStage:"legacy-stage"});
  db.update(schema.sourceDocuments).set({archivedAt:new Date()}).where(eq(schema.sourceDocuments.id,f.source.id)).run();
  const active=await f.api.listSources.query({projectId:f.project.id});
  expect(active.items).toEqual([]);
  expect(active.counts.total).toBe(0);
  expect(Object.values(active.counts.stages).every(count=>count===0)).toBe(true);
  const history=await f.api.listSources.query({projectId:f.project.id,includeArchived:true});
  expect(history.items).toHaveLength(1);expect(history.counts.total).toBe(0);
  const before=snapshot();
  await expect(f.api.updateSourceMetadata.mutate({...f.input,expectedVersion:1,expectedProjectVersion:1,title:"No revival.txt"})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  expect(snapshot()).toEqual(before);
});
