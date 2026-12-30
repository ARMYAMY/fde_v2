import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { TRPCError } from "@trpc/server";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { CFB } from "xlsx";
import { libraryExtensions, libraryFileLimit, libraryTotalLimit } from "@contracts/libraryUpload";
import * as schema from "@db/schema";
import { projectMcpLibraryTools } from "../../api/application/project/mcp/libraryQueries";
import { projectMcpLibraryWriteTools } from "../../api/application/project/mcp/libraryWrites";
import { downloadLibraryOriginal } from "../../api/application/project/libraryDownload";
import { readProjectFileUpload, uploadProjectFile } from "../../api/application/project/mcp/libraryUpload";
import * as originals from "../../api/core/project/storeLibraryOriginal";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";

// The project use case receives a synthetic authorization callback. No PAT is
// issued, and no public write tool or HTTP transport is installed.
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
const previous = {
  projectFileRoot: env.projectFileRoot, featureProjectSpace: env.featureProjectSpace,
  featureProjectMemoryWrite: env.featureProjectMemoryWrite,
};
let root: string;
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);
beforeEach(async () => {
  root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-library-upload-"));
  sqlite.exec("SAVEPOINT mcp_upload");
  Object.assign(env, { projectFileRoot: root, featureProjectSpace: true, featureProjectMemoryWrite: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env, previous);
  sqlite.exec("ROLLBACK TO mcp_upload; RELEASE mcp_upload");
});
afterAll(() => { sqlite.close(); });

function fixture() {
  const [owner, member] = ["owner", "member"].map(username => db.insert(schema.users).values({
    username, role: "user", status: "approved", passwordHash: "synthetic-unused",
  }).returning({
    id: schema.users.id, role: schema.users.role, username: schema.users.username, displayName: schema.users.displayName,
  }).get());
  const group = db.insert(schema.customerGroups).values({ name: "合成客户", normalizedName: "fixture" }).returning().get();
  const [project, other] = ["A", "B"].map(code => db.insert(schema.projects).values({
    code, name: "合成项目" + code, customerGroupId: group.id, ownerUserId: owner.id, accessLevel: "restricted",
  }).returning().get());
  for (const projectId of [project.id, other.id])
    db.insert(schema.projectMembers).values({ projectId, userId: owner.id, role: "owner", createdBy: owner.id }).run();
  db.insert(schema.projectMembers).values({
    projectId: project.id, userId: member.id, role: "observer", createdBy: owner.id,
  }).run();

  const controller = new AbortController();
  let active = true;
  const context = (user = owner, tokenId = 41) => ({
    tokenId, signal: controller.signal,
    revalidateProjectWrite: () => active ? { tokenId, user } : null,
  });
  return { owner, member, project, other, controller, context, revoke() { active = false; } };
}

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function selection(projectId: number, fileName = "合成.txt", bytes: Buffer = Buffer.from("合成正文")) {
  const file = new File([new Uint8Array(bytes)], fileName);
  const input: Parameters<typeof uploadProjectFile>[1] = {
    projectId, operationId: randomUUID(), expectedProjectVersion: 0, materialStage: "程序开发",
    occurredAt: "2026-12-10T01:02:03.000Z", fileName, fileSize: file.size, sha256: hash(bytes),
  };
  return { file, input };
}

// Match #402's synthetic signatures without importing its test suite or client.
function container(name: string, zip: boolean) {
  const cfb = CFB.utils.cfb_new();
  if (zip && name.endsWith(".xml")) CFB.utils.cfb_add(cfb, "[Content_Types].xml", Buffer.from("fixture"));
  CFB.utils.cfb_add(cfb, name, Buffer.from("fixture " + name));
  return Buffer.from(CFB.write(cfb, { type: "buffer", fileType: zip ? "zip" : "cfb" }));
}
const canvas = createCanvas(2, 2);
const formats: Record<typeof libraryExtensions[number], Buffer> = {
  pdf: Buffer.from("%PDF-1.4\n% synthetic\n%%EOF"),
  doc: container("WordDocument", false), ppt: container("PowerPoint Document", false),
  xls: container("Workbook", false), docx: container("word/document.xml", true),
  pptx: container("ppt/presentation.xml", true), xlsx: container("xl/workbook.xml", true),
  md: Buffer.from("\uFEFF  # 合成正文 \r\n末尾空白  \r\n"), txt: Buffer.from("\uFEFF  合成正文\r\n", "utf16le"),
  html: Buffer.from("<!doctype html><html><script>window.synthetic=1</script></html>"),
  png: canvas.toBuffer("image/png"), jpg: canvas.toBuffer("image/jpeg"),
  jpeg: canvas.toBuffer("image/jpeg"), webp: canvas.toBuffer("image/webp"),
  mp3: Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)]), zip: container("fixture.txt", true),
};

it.each(libraryExtensions)("preserves uploaded %s bytes and the original name for another member", async ext => {
  const { owner, member, project, context } = fixture();
  const bytes = formats[ext];
  const { input, file } = selection(project.id, "中文 原件 (1)." + ext.toUpperCase(), bytes);
  const result = await uploadProjectFile(owner, input, file, context());
  expect(result).toMatchObject({
    state: "saved", projectId: project.id, operationId: input.operationId, name: file.name,
    size: bytes.length, stage: input.materialStage, version: 0, projectVersion: 1, duplicate: false,
  });
  expect(JSON.stringify(result)).not.toMatch(/storageKey|passwordHash|fingerprint|token|合成正文|window\.synthetic/);
  const downloaded = await downloadLibraryOriginal(result.sourceDocumentId, root, async () => member);
  expect(downloaded.name).toBe(file.name);
  expect(downloaded.bytes).toEqual(bytes);
  expect(downloaded.sha256).toBe(input.sha256);
  expect(db.select().from(schema.backgroundJobs).all()).toEqual([]);
});

function writes() {
  return {
    sources: db.select().from(schema.sourceDocuments).all(),
    events: db.select().from(schema.projectEvents).where(eq(schema.projectEvents.actionType, "source.file_uploaded")).all(),
    audits: db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "source.file_uploaded")).all(),
    outbox: db.select().from(schema.domainOutbox).all(),
    projects: db.select().from(schema.projects).all(),
  };
}

it("does not duplicate effects on concurrent submission, lost response or a repeat selection", async () => {
  const { owner, context, project, other } = fixture();
  const { file, input } = selection(project.id);
  const upload = () => uploadProjectFile(owner, input, file, context());
  expect(await readProjectFileUpload(owner, input, context())).toBeNull();
  const calls = await Promise.allSettled([upload(), upload()]);
  expect(calls.some(call => call.status === "fulfilled")).toBe(true);
  // Simulate losing the successful response. Recover only from the original receipt.
  const receipt = await readProjectFileUpload(owner, input, context());
  const snapshot = writes();
  const source = snapshot.sources[0];
  expect(receipt).toMatchObject({ state: "saved", operationId: input.operationId, sourceDocumentId: source.id, duplicate: false });
  expect(JSON.stringify(receipt)).not.toMatch(/storageKey|token|fingerprint|合成正文/);
  for (const rows of [snapshot.sources, snapshot.audits, snapshot.events, snapshot.outbox]) expect(rows).toHaveLength(1);
  expect(snapshot.audits[0]).toMatchObject({ actorUserId: owner.id, entityId: source.id });
  expect(JSON.stringify([snapshot.audits, snapshot.events, snapshot.outbox])).not.toMatch(/合成正文|storageKey|passwordHash/);
  expect(await upload()).toEqual(receipt);
  expect(await uploadProjectFile(owner, { ...input, operationId: randomUUID(), expectedProjectVersion: 1 }, file, context()))
    .toMatchObject({ sourceDocumentId: source.id, duplicate: true });
  const otherToken = context(owner, 42);
  await expect(readProjectFileUpload(owner, input, otherToken)).rejects.toThrow();
  await expect(uploadProjectFile(owner, input, file, otherToken)).rejects.toThrow();
  for (const patch of [
    { projectId: other.id }, { materialStage: "其他" }, { sha256: "0".repeat(64) },
    { expectedProjectVersion: 1 }, { occurredAt: "2026-12-11T01:02:03.000Z" },
  ]) {
    const changed = { ...input, ...patch };
    await expect(readProjectFileUpload(owner, changed, context())).rejects.toThrow();
    await expect(uploadProjectFile(owner, changed, file, context())).rejects.toThrow();
  }
  expect(writes()).toEqual(snapshot);
  expect(await readdir(path.join(root, String(project.id)))).toEqual([path.basename(source.storageKey!)]);
});

it("requires a current revision for a new operation even when its bytes already exist", async () => {
  const { owner, project, context } = fixture();
  const { file, input } = selection(project.id);
  const original = await uploadProjectFile(owner, input, file, context());
  const once = writes();
  const stale = { ...input, operationId: randomUUID() };
  await expect(uploadProjectFile(owner, stale, file, context())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await readProjectFileUpload(owner, stale, context())).toMatchObject({ state: "failed" });
  expect(await uploadProjectFile(owner, input, file, context())).toEqual(original);
  const current = { ...input, operationId: randomUUID(), expectedProjectVersion: original.projectVersion };
  expect(await uploadProjectFile(owner, current, file, context()))
    .toMatchObject({ sourceDocumentId: original.sourceDocumentId, duplicate: true });
  expect(writes()).toEqual(once);
  expect(await readdir(path.join(root, String(project.id)))).toHaveLength(1);
});

it("keeps search, stage counts, original and upload receipt consistent across a later edit", async () => {
  const { owner, member, project, context } = fixture();
  const { file, input } = selection(project.id, "阶段草案.docx", formats.docx);
  const result = await uploadProjectFile(owner, input, file, context());
  const { projectId, sourceDocumentId, projectVersion, version } = result;
  const list = (search: string) => projectMcpLibraryTools.find(tool => tool.name === "list_project_files")!
    .execute(member, { projectId, search });
  expect(await list("草案")).toMatchObject({
    items: [{ sourceDocumentId }], counts: { total: 1, stages: { 程序开发: 1, 软件测试: 0 } },
  });
  await projectMcpLibraryWriteTools[0].execute(owner, {
    projectId, sourceDocumentId, operationId: randomUUID(),
    expectedVersion: version, expectedProjectVersion: projectVersion, title: "交付", materialStage: "软件测试",
  });
  const current = { name: "交付.docx", stage: "软件测试", sourceDocumentId };
  expect(await list("草案")).toMatchObject({ items: [] });
  expect(await list("交付")).toMatchObject({
    items: [current], counts: { total: 1, stages: { 程序开发: 0, 软件测试: 1 } },
  });
  const once = writes();
  const receipt = await readProjectFileUpload(owner, input, context());
  expect(receipt).toMatchObject({ ...current, state: "saved", version: 1, projectVersion: 2, duplicate: false });
  expect(await uploadProjectFile(owner, input, file, context())).toEqual(receipt);
  expect(writes()).toEqual(once);
  expect(await downloadLibraryOriginal(sourceDocumentId, root, async () => member))
    .toMatchObject({ name: input.fileName, bytes: formats.docx, sha256: input.sha256 });
  db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, sourceDocumentId)).run();
  await expect(readProjectFileUpload(owner, input, context())).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(uploadProjectFile(owner, input, file, context())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(writes().sources).toHaveLength(1);
});

it("rejects unsupported content, unsafe names, mismatched declarations, invalid stages and oversized files", async () => {
  const { owner, project, context } = fixture();
  const before = writes();
  for (const name of ["合成.exe", "伪装.pdf", "../合成.txt", "空文件.txt"]) {
    const { file, input } = selection(project.id, name, name === "空文件.txt" ? Buffer.alloc(0) : undefined);
    await expect(uploadProjectFile(owner, input, file, context())).rejects.toThrow();
  }
  const { file, input } = selection(project.id);
  for (const patch of [
    { fileName: "另一份.txt" }, { fileSize: file.size + 1 }, { sha256: "0".repeat(64) }, { materialStage: "无效阶段" },
  ]) await expect(uploadProjectFile(owner, { ...input, ...patch }, file, context())).rejects.toThrow();
  // Reject the declared size before allocating an oversized buffer.
  Object.defineProperty(file, "size", { value: libraryFileLimit + 1 });
  const read = vi.spyOn(file, "arrayBuffer");
  await expect(uploadProjectFile(owner, { ...input, fileSize: file.size }, file, context())).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(writes()).toEqual(before);
  expect(await readdir(root)).toEqual([]);
});

it("enforces aggregate capacity and rolls back even a late outbox failure before safely retrying", async () => {
  const { owner, project, context } = fixture();
  const { file, input } = selection(project.id);
  const upload = () => uploadProjectFile(owner, input, file, context());
  const reserved = db.insert(schema.sourceDocuments).values({
    projectId: project.id, customerGroupId: project.customerGroupId, createdBy: owner.id, occurredAt: new Date(),
    sourceType: "file", title: "合成容量占用", fileSize: libraryTotalLimit,
  }).returning().get();
  const before = writes();
  await expect(upload()).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  expect(writes()).toEqual(before);
  db.delete(schema.sourceDocuments).where(eq(schema.sourceDocuments.id, reserved.id)).run();
  const empty = writes();
  sqlite.exec("CREATE TEMP TRIGGER reject_upload BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  await expect(upload()).rejects.toThrow();
  expect(await readProjectFileUpload(owner, input, context())).toMatchObject({ state: "failed" });
  expect(writes()).toEqual(empty);
  expect(await readdir(path.join(root, String(project.id)))).toEqual([]);
  sqlite.exec("DROP TRIGGER reject_upload");
  expect(await upload()).toMatchObject({ state: "saved", operationId: input.operationId });
  expect(writes().sources).toHaveLength(1);
});

it("rejects observers, cross-project callers, changed principals and stale project versions", async () => {
  const { owner, member, project, other, context } = fixture();
  const { file, input } = selection(project.id);
  const before = writes();
  await expect(uploadProjectFile(member, input, file, context(member))).rejects.toBeInstanceOf(TRPCError);
  await expect(uploadProjectFile(member, { ...input, projectId: other.id }, file, context(member))).rejects.toBeInstanceOf(TRPCError);
  await expect(uploadProjectFile(owner, input, file, context(member))).rejects.toBeInstanceOf(TRPCError);
  await expect(uploadProjectFile(owner, input, file, { ...context(), tokenId: 99 })).rejects.toBeInstanceOf(TRPCError);
  for (const key of ["featureProjectMemoryWrite", "featureProjectSpace"]) {
    Object.assign(env, { [key]: false });
    await expect(uploadProjectFile(owner, input, file, context())).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(readProjectFileUpload(owner, input, context())).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    Object.assign(env, { [key]: true });
  }
  await expect(uploadProjectFile(owner, { ...input, expectedProjectVersion: 2 }, file, context())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(writes()).toEqual(before);
});

it("refuses a saved receipt when the registered size no longer matches the delivered bytes", async () => {
  const { owner, project, context } = fixture();
  const { file, input } = selection(project.id);
  const { sourceDocumentId } = await uploadProjectFile(owner, input, file, context());
  db.update(schema.sourceDocuments).set({ fileSize: input.fileSize + 1 })
    .where(eq(schema.sourceDocuments.id, sourceDocumentId)).run();
  const once = writes();
  await expect(readProjectFileUpload(owner, input, context())).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(uploadProjectFile(owner, input, file, context())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(writes()).toEqual(once);
});

it("never confirms a saved receipt against corrupted bytes or rewrites the original on replay", async () => {
  const { owner, context, project } = fixture();
  const { file, input } = selection(project.id);
  await uploadProjectFile(owner, input, file, context());
  const before = writes();
  const key = before.sources[0].storageKey!;
  const altered = Buffer.alloc(file.size, 65);
  await writeFile(path.join(root, key), altered);
  await expect(readProjectFileUpload(owner, input, context())).rejects.toBeInstanceOf(TRPCError);
  await expect(uploadProjectFile(owner, input, file, context())).rejects.toBeInstanceOf(TRPCError);
  expect(writes()).toEqual(before);
  expect(await readdir(path.join(root, String(project.id)))).toEqual([path.basename(key)]);
  expect(await readFile(path.join(root, key))).toEqual(altered);
});

it("does not forward secrets from the transport and denies unauthenticated input", async () => {
  const { owner, context, project } = fixture();
  const { file, input } = selection(project.id);
  const before = writes();
  const delivery = {
    ...context(),
    revalidateProjectWrite(): never {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "private-marker", cause: new Error("private-marker") });
    },
  };
  for (const run of [
    () => uploadProjectFile(owner, input, file, delivery),
    () => readProjectFileUpload(owner, input, delivery),
  ]) {
    const failure = await run().catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "UNAUTHORIZED", message: "上传授权已失效，请重新认证" });
    expect((failure as TRPCError).cause).toBeUndefined();
  }
  await expect(uploadProjectFile({ ...owner, passwordChangeOnly: true }, input, file, context()))
    .rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(writes()).toEqual(before);
  expect(await readdir(root)).toEqual([]);
});

it.each(["cancel", "token", "membership", "password", "role"])("stops %s changes after writing bytes but before registration", async change => {
  const { owner, context, controller, revoke, project } = fixture();
  const { file, input } = selection(project.id);
  const before = writes();
  const store = originals.storeLibraryOriginal;
  let pending: unknown;
  let reachedRegistration = false;
  const spy = vi.spyOn(originals, "storeLibraryOriginal").mockImplementationOnce(async (dir, id, ext, bytes, operation, register) => {
    pending = await readProjectFileUpload(owner, input, context());
    return store(dir, id, ext, bytes, operation, key => {
      reachedRegistration = true;
      if (change === "cancel") controller.abort();
      if (change === "token") revoke();
      if (change === "password" || change === "role")
        db.update(schema.users).set(change === "password" ? { mustChangePassword: true } : { role: "admin" })
          .where(eq(schema.users.id, owner.id)).run();
      if (change === "membership")
        db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, owner.id)).run();
      return register(key);
    });
  });
  await expect(uploadProjectFile(owner, input, file, context())).rejects.toThrow();
  expect(spy).toHaveBeenCalledOnce();
  expect(pending).toMatchObject({ state: "pending", projectId: project.id, operationId: input.operationId });
  expect(reachedRegistration).toBe(true);
  expect(writes()).toEqual(before);
  expect(await readdir(path.join(root, String(project.id)))).toEqual([]);
});

it.each(["lookup", "replay"])("refuses %s when authorization expires during original verification", async action => {
  const { owner, context, revoke, project } = fixture();
  const { file, input } = selection(project.id);
  await uploadProjectFile(owner, input, file, context());
  const before = writes();
  const verify = originals.verifyExistingOriginal;
  const spy = vi.spyOn(originals, "verifyExistingOriginal").mockImplementationOnce(async (...args) => {
    await verify(...args);
    revoke();
  });
  const response = action === "lookup" ? readProjectFileUpload(owner, input, context())
    : uploadProjectFile(owner, input, file, context());
  await expect(response).rejects.toThrow();
  expect(spy).toHaveBeenCalledOnce();
  await expect(uploadProjectFile(owner, input, file, context())).rejects.toThrow();
  expect(writes()).toEqual(before);
});
