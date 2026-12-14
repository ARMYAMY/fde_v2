import { beforeAll, beforeEach, afterEach, afterAll, it, expect, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../../api/lib/env";
import { listReadyProjectAnalysisExtractions } from "../../api/repositories/projectAiAnalysisRepository";
import { listCandidateSourceExtractions, saveCandidateBatch } from "../../db/repositories/project-ai/candidateRepository";
import { searchProjectMemory } from "../../db/repositories/project/projectMemorySearch";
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

async function recycleFileFixture() {
  const f = await fixture();
  const root = await mkdtemp(
    path.join(process.env.FDE_TEST_ROOT!, "recycle-files-")
  );
  const key = "registered.txt";
  const target = path.join(root, key);
  const bytes = Buffer.from("Synthetic original bytes");
  await writeFile(target, bytes);
  const original = db
    .update(schema.sourceDocuments)
    .set({
      storageKey: key,
      fileSha256: createHash("sha256").update(bytes).digest("hex"),
      fileSize: bytes.length,
      materialStage: "需求分析",
    })
    .where(eq(schema.sourceDocuments.id, f.source.id))
    .returning()
    .get();
  const owner = await f.client(f.owner.id);
  const member = await f.client(f.member.id);
  const token = await issueAccessToken(f.member.id, 0);
  const download = () =>
    app.request(`/api/project-files/${original.id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  const change = (action: "recycle" | "restore", expectedVersion: number) => ({
    kind: "file" as const,
    id: String(original.id),
    projectId: f.project.id,
    expectedVersion,
    action,
    operationId: randomUUID(),
  });
  return { f, root, target, bytes, original, owner, member, download, change };
}

it("blocks old file links and fresh AI selection while retaining historical evidence and the exact original", async () => {
  const { f, root, target, bytes, original, owner, member, download, change } =
    await recycleFileFixture();
  const flags = {
    projectFileRoot: env.projectFileRoot,
    featureProjectMemoryAi: env.featureProjectMemoryAi,
    projectMemoryAiAudience: env.projectMemoryAiAudience,
  };
  Object.assign(env, {
    projectFileRoot: root,
    featureProjectMemoryAi: true,
    projectMemoryAiAudience: "owners",
  });
  try {
    db.insert(schema.sourceDocumentExtractions)
      .values({
        sourceDocumentId: original.id,
        status: "ready",
        parserType: "text",
        parserVersion: "test",
        contentText: "historical quote",
      })
      .run();
    const run = db
      .insert(schema.projectAiRuns)
      .values({
        projectId: f.project.id,
        sourceScopeJson: [original.id],
        model: "synthetic",
        promptVersion: "test",
        inputHash: "synthetic-input",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    const candidate = db
      .insert(schema.projectAiCandidates)
      .values({
        aiRunId: run.id,
        projectId: f.project.id,
        candidateType: "requirement",
        payloadJson: {},
        sourceDocumentId: original.id,
        evidenceQuote: "historical quote",
        evidenceLocatorJson: {},
        dedupeKey: "history",
      })
      .returning()
      .get();
    // Keep a pre-recycle search index to exercise both FTS and short-query fallback while the index is stale.
    sqlite.exec(
      "CREATE TABLE IF NOT EXISTS project_memory_search_chunks(id INTEGER PRIMARY KEY,project_id INTEGER,source_type TEXT,source_id INTEGER,title TEXT,content TEXT,raw_only INTEGER,updated_at INTEGER)"
    );
    sqlite.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS project_memory_search_fts USING fts5(title,content,tokenize='trigram')"
    );
    sqlite
      .prepare(
        "INSERT INTO project_memory_search_chunks VALUES(1,?,'source_document',?,'indexed','historical quote',1,1)"
      )
      .run(f.project.id, original.id);
    sqlite
      .prepare(
        "INSERT INTO project_memory_search_fts(rowid,title,content) VALUES(1,'indexed','historical quote')"
      )
      .run();
    const search = (query: string) =>
      searchProjectMemory(f.project.id, query, 5, true);
    expect(search("historical")).toHaveLength(1);
    expect((await download()).status).toBe(200);

    await owner.libraryRecycle.change.mutate(change("recycle", 0));
    expect((await download()).status).toBe(404);
    expect(await readFile(target)).toEqual(bytes);
    expect(
      (
        await member.projectMemory.listSources.query({
          projectId: f.project.id,
          includeArchived: true,
        })
      ).items
    ).toEqual([]);
    expect(search("historical")).toEqual([]);
    expect(search("qu")).toEqual([]);
    expect(
      await listReadyProjectAnalysisExtractions(f.project.id, [original.id])
    ).toEqual([]);
    expect(
      await listCandidateSourceExtractions(f.project.id, [original.id])
    ).toEqual([]);
    expect(() => saveCandidateBatch(run, [], () => "unused")).toThrow();
    await expect(
      member.projectMemory.parseStatus.query({ sourceDocumentId: original.id })
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    expect(
      await member.projectMemory.aiCandidateEvidence.query({
        candidateId: candidate.id,
      })
    ).toMatchObject({
      sourceDocumentId: original.id,
      evidenceQuote: "historical quote",
    });
    await expect(
      (await f.client(f.outsider.id)).projectMemory.aiCandidateEvidence.query({
        candidateId: candidate.id,
      })
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });

    await member.libraryRecycle.change.mutate(change("restore", 1));
    const restored = (
      await owner.projectMemory.listSources.query({ projectId: f.project.id })
    ).items[0];
    expect(restored).toMatchObject({
      ...original,
      version: 2,
      updatedAt: expect.any(Date),
    });
    expect(search("historical")).toHaveLength(1);
    expect(
      await listReadyProjectAnalysisExtractions(f.project.id, [original.id])
    ).toHaveLength(1);
    const response = await download();
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  } finally {
    Object.assign(env, flags);
  }
});

it("retains the recycled file while the original is missing, changed, or a normalized name conflicts", async () => {
  const { f, root, target, bytes, original, owner, member, change } =
    await recycleFileFixture();
  const previousRoot = env.projectFileRoot;
  Object.assign(env, { projectFileRoot: root });
  try {
    await owner.libraryRecycle.change.mutate(change("recycle", 0));
    const request = change("restore", 1);
    const stored = () =>
      db
        .select()
        .from(schema.sourceDocuments)
        .where(eq(schema.sourceDocuments.id, original.id))
        .get();
    const archived = stored();
    Object.assign(env, { projectFileRoot: path.join(root, "missing") });
    await expect(
      member.libraryRecycle.change.mutate(request)
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    Object.assign(env, { projectFileRoot: root });
    await writeFile(target, Buffer.alloc(bytes.length, 65));
    await expect(
      member.libraryRecycle.change.mutate(request)
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(stored()).toEqual(archived);
    await writeFile(target, bytes);
    const conflict = db
      .insert(schema.sourceDocuments)
      .values({
        projectId: f.project.id,
        customerGroupId: f.project.customerGroupId,
        sourceType: "note",
        title: " original.TXT ",
        occurredAt: new Date(),
        createdBy: f.member.id,
      })
      .returning()
      .get();
    await expect(
      member.libraryRecycle.change.mutate(request)
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(stored()).toEqual(archived);
    await member.libraryRecycle.change.mutate({
      ...change("recycle", 0),
      id: String(conflict.id),
    });
    await member.libraryRecycle.change.mutate(request);
    expect(stored()).toMatchObject({
      ...original,
      version: 2,
      updatedAt: expect.any(Date),
    });
  } finally {
    Object.assign(env, { projectFileRoot: previousRoot });
  }
});
