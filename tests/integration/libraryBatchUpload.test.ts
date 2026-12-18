import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { changeLibraryEntry } from "../../api/application/project/libraryRecycle";
import { updateLibraryMetadata } from "../../api/application/project/libraryMetadata";
import { projectFileRoot } from "../../api/core/project/projectFileRoot";
import * as storage from "../../api/core/project/storeLibraryOriginal";
import * as formats from "../../api/core/project/libraryFormat";
import { beforeAll, beforeEach, afterEach, afterAll, it, expect, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { createHash, randomUUID } from "node:crypto";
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
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "library-batch.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { beginLibraryOperation } from "../../api/application/project/libraryUploadOperation";
const db = getDb(), sqlite = getSqliteClient(), app = createApp();
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length) throw Error("Owned empty fixture required");
  for (const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema))) sqlite.exec(sql);
}, 30000);
beforeEach(() => sqlite.exec("SAVEPOINT batch_upload"));
afterEach(() => { vi.restoreAllMocks(); sqlite.exec("ROLLBACK TO batch_upload; RELEASE batch_upload"); });
afterAll(() => sqlite.close());
async function fixture() {
  const user = db.insert(schema.users).values({ username: "batch-owner", passwordHash: "synthetic", role: "user", status: "approved" }).returning().get();
  const member = db.insert(schema.users).values({ username: "batch-member", passwordHash: "synthetic", role: "user", status: "approved" }).returning().get();
  const group = db.insert(schema.customerGroups).values({ name: "Batch synthetic", normalizedName: "batch" }).returning().get();
  const projects = [1,2].map(i => db.insert(schema.projects).values({ code: "BATCH-"+i, name: "Synthetic", accessLevel: "restricted", customerGroupId: group.id, ownerUserId: user.id }).returning().get());
  for (const project of projects) for (const person of [user,member])
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: person.id, role: person.id === user.id ? "owner" : "developer", createdBy: user.id }).run();
  const token = await issueAccessToken(user.id,0);
  const project = projects[0], id = randomUUID(), time = new Date().toISOString();
  const version = () => db.select().from(schema.projects).where(eq(schema.projects.id,project.id)).get()!.version;
  const post = (patch: Record<string,string> = {}, content="synthetic bytes") => {
    const form = new FormData();
    for (const [key,value] of Object.entries({ projectId:String(project.id), expectedProjectVersion:String(version()),
      operationId:id, occurredAt:time, materialStage:"需求分析", title:"batch.txt", ...patch })) form.set(key,value);
    form.set("file",new File([content],"batch.txt",{type:"text/plain"}));
    return app.request("/api/project-files/upload",{method:"POST",headers:{Authorization:"Bearer "+token},body:form});
  };
  const query = (operationId = id) => app.request("/api/project-files/uploads/"+operationId+"?projectId="+project.id,{headers:{Authorization:"Bearer "+token}});
  return {user,member,project,projects,id,time,post,query,version,token};
}
it("commits one record for concurrent same operations and returns a durable result after a lost response", async () => {
  const f=await fixture();
  const results=await Promise.all([f.post(),f.post()]);
  expect(results.some(r=>r.status===201)).toBe(true);
  const receipt=await (await f.query()).json();
  expect(receipt.operation).toMatchObject({operationId:f.id,state:"saved"});
  const before=db.select().from(schema.sourceDocuments).all();
  expect(before).toHaveLength(1);
  expect((await f.post({expectedProjectVersion:"0"})).status).toBe(200);
  expect(db.select().from(schema.sourceDocuments).all()).toEqual(before);
  // A new explicit selection has a new operation, but inherits #274 content deduplication.
  expect((await f.post({operationId:randomUUID()})).status).toBe(200);
  expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(1);
  const changedParameters: Record<string, string>[] = [{title:"changed.txt"},{materialStage:"其他"},{projectId:String(f.projects[1].id)}];
  for (const patch of changedParameters)
    expect((await f.post(patch)).status).toBe(409);
  expect((await f.post({},"changed bytes")).status).toBe(409);
});
it("retries the same bound operation after registration rollback without duplicating saved materials", async () => {
  const f=await fixture();
  sqlite.exec("CREATE TEMP TRIGGER reject_batch BEFORE INSERT ON source_documents BEGIN SELECT RAISE(ABORT,'synthetic registration failure'); END");
  expect((await f.post()).status).toBe(500);
  expect((await (await f.query()).json()).operation.state).toBe("failed");
  expect(db.select().from(schema.sourceDocuments).all()).toEqual([]);
  sqlite.exec("DROP TRIGGER reject_batch");
  expect((await f.post()).status).toBe(201);
  expect((await (await f.query()).json()).operation.state).toBe("saved");
});
it("rechecks account permission on result lookup and rejects pending replays rather than guessing", async () => {
  const f=await fixture();
  const bytes = Buffer.from("synthetic bytes");
  const fingerprint = createHash("sha256").update(JSON.stringify([
    f.project.id, "batch.txt", f.time, "需求分析", null, "", "batch.txt", bytes.length,
    createHash("sha256").update(bytes).digest("hex"),
  ])).digest("hex");
  beginLibraryOperation({id:f.user.id,role:f.user.role}, f.project.id, f.id, fingerprint);
  expect((await (await f.query()).json()).operation.state).toBe("pending");
  expect((await f.post()).status).toBe(409);
  db.update(schema.users).set({status:"disabled"}).where(eq(schema.users.id,f.user.id)).run();
  expect([401,403]).toContain((await f.query()).status);
  expect([401,403]).toContain((await f.post()).status);
  expect(db.select().from(schema.sourceDocuments).all()).toEqual([]);
});
it("records a version failure as retryable and refuses changed business parameters", async () => {
  const f=await fixture();
  db.update(schema.projects).set({version:3}).where(eq(schema.projects.id,f.project.id)).run();
  expect((await f.post({expectedProjectVersion:"0"})).status).toBe(409);
  expect((await (await f.query()).json()).operation.state).toBe("failed");
  expect((await f.post({materialStage:"其他"})).status).toBe(409);
  expect((await f.post()).status).toBe(201);
});

it("revalidates authorization after reading and validating the upload bytes", async () => {
  const f = await fixture();
  const original = formats.verifiedLibraryMime;
  vi.spyOn(formats, "verifiedLibraryMime").mockImplementation((...args) => {
    const type = original(...args);
    db.update(schema.users).set({status:"disabled"}).where(eq(schema.users.id,f.user.id)).run();
    return type;
  });
  expect((await f.post()).status).toBe(403);
  expect(db.select().from(schema.sourceDocuments).all()).toEqual([]);
});

it.each(["replay", "same content", "receipt lookup"])(
  "rejects %s when another editor recycles the original during disk verification", async route => {
    const f = await fixture();
    expect((await f.post()).status).toBe(201);
    const original = db.select().from(schema.sourceDocuments).get()!;
    const directory = path.join(projectFileRoot(), String(f.project.id));
    const files = (await readdir(directory)).sort();
    const operationId = route === "same content" ? randomUUID() : f.id;
    const target = { projectId: f.project.id, id: String(original.id), kind: "file" as const };
    const verify = storage.verifyExistingOriginal;
    vi.spyOn(storage, "verifyExistingOriginal").mockImplementationOnce(async (...args) => {
      await verify(...args);
      await changeLibraryEntry(f.member, {
        ...target, action: "recycle", expectedVersion: original.version, operationId: randomUUID(),
      });
    });

    const interrupted = route === "receipt lookup" ? await f.query() : await f.post({operationId});
    expect(interrupted.status).toBe(409);
    expect(await interrupted.json()).toMatchObject({error: expect.stringContaining("当前不可用")});
    expect((await f.query(operationId)).status).toBe(409);
    expect((await f.post({operationId})).status).toBe(409);
    const rows = db.select().from(schema.sourceDocuments).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id: original.id, storageKey: original.storageKey, archivedAt: expect.any(Date)});
    expect((await readdir(directory)).sort()).toEqual(files);

    const restored = await changeLibraryEntry(f.member, {
      ...target, action: "restore", expectedVersion: rows[0].version, operationId: randomUUID(),
    });
    // An unchanged original may be renamed while its bytes are checked. Return the latest row and revision.
    vi.spyOn(storage, "verifyExistingOriginal").mockImplementationOnce(async (...args) => {
      await verify(...args);
      updateLibraryMetadata(f.member, {
        sourceDocumentId: original.id, expectedVersion: restored.version, expectedProjectVersion: f.version(), title: "restored-batch.txt",
      });
    });
    const result = await f.post({operationId, expectedProjectVersion: "0"});
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      operationId, duplicate: true, projectVersion: f.version(),
      item: {id: original.id, title: "restored-batch.txt", storageKey: original.storageKey, archivedAt: null},
    });
    expect((await (await f.query(operationId)).json()).operation).toMatchObject({
      state: "saved", sourceDocumentId: original.id, duplicate: route === "same content",
    });
    expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(1);
    expect((await readdir(directory)).sort()).toEqual(files);
    expect(await readFile(path.join(projectFileRoot(), original.storageKey!))).toEqual(Buffer.from("synthetic bytes"));
  }
);

it.each(["writer revoked", "original replaced"])("rechecks %s before acknowledging an upload replay", async change => {
  const f = await fixture();
  expect((await f.post()).status).toBe(201);
  const row = db.select().from(schema.sourceDocuments).get()!;
  const verify = storage.verifyExistingOriginal;
  vi.spyOn(storage, "verifyExistingOriginal").mockImplementationOnce(async (...args) => {
    await verify(...args);
    if (change === "writer revoked") {
      db.update(schema.users).set({status: "disabled"}).where(eq(schema.users.id, f.user.id)).run();
    } else {
      db.update(schema.sourceDocuments).set({fileSha256: "0".repeat(64)}).where(eq(schema.sourceDocuments.id, row.id)).run();
    }
  });
  const response = await f.post();
  expect(response.status).toBe(change === "writer revoked" ? 403 : 409);
  expect(await response.json()).not.toHaveProperty("item");
});

it("distinguishes rejection before operation registration from a storage failure and safe retry", async () => {
  const f = await fixture();
  const auth = { Authorization: "Bearer " + f.token };
  const url = "/api/project-files/upload";
  const lookup = "/api/project-files/uploads/" + f.id + "?projectId=" + f.project.id;
  const changed = { ...auth, "X-Upload-Actor": String(f.member.id) };
  expect((await app.request(url, { method: "POST", headers: changed })).status).toBe(403);
  expect((await app.request(lookup, { headers: changed })).status).toBe(403);
  const malformed = await app.request(url, {
    method: "POST", headers: { ...auth, "Content-Type": "multipart/form-data" }, body: "broken multipart",
  });
  expect(malformed.status).toBe(500);
  expect((await (await f.query()).json()).operation).toBeNull();
  expect((await f.post({}, "")).status).toBe(413);
  expect((await (await f.query()).json()).operation).toBeNull();
  const write = vi.spyOn(storage, "storeLibraryOriginal").mockImplementationOnce(async () => {
    expect((await (await f.query()).json()).operation.state).toBe("pending");
    throw Error("synthetic storage failure");
  });
  try {
    expect((await f.post()).status).toBe(500);
    expect(write).toHaveBeenCalledOnce();
    expect((await (await f.query()).json()).operation.state).toBe("failed");
    expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(0);
  } finally { write.mockRestore(); }
  expect((await f.post()).status).toBe(201);
  expect((await (await f.query()).json()).operation.state).toBe("saved");
  expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(1);
  expect(db.select().from(schema.projectEvents).where(eq(schema.projectEvents.actionType, "source.upload_operation")).all()).toHaveLength(1);
});
