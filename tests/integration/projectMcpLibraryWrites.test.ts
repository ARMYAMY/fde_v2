import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as schema from "@db/schema";
import { projectTools } from "../../api/application/mcp/projectTools";
import { createToolRegistry } from "../../api/application/mcp/tool";
import { downloadLibraryOriginal } from "../../api/application/project/libraryDownload";
import { listLibrarySources, updateLibraryMetadata } from "../../api/application/project/libraryMetadata";
import { projectMcpLibraryWriteTools } from "../../api/application/project/mcp/libraryWrites";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { projectQueryNames } from "../support/projectMcpQueries";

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
const { featureProjectMemoryWrite, featureProjectSpace, featureProjectMcpDownload } = env;
const [tool] = projectMcpLibraryWriteTools;
const bytes = Buffer.from("# 合成测试资料\r\n中文原始字节");
const digest = createHash("sha256").update(bytes).digest("hex");

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
}, 30_000);
beforeEach(() => {
  sqlite.exec("SAVEPOINT mcp_library_writes");
  Object.assign(env, { featureProjectMemoryWrite: true, featureProjectSpace: true, featureProjectMcpDownload: false });
});
afterEach(() => {
  Object.assign(env, { featureProjectMemoryWrite, featureProjectSpace, featureProjectMcpDownload });
  sqlite.exec("ROLLBACK TO mcp_library_writes; RELEASE mcp_library_writes");
});
afterAll(() => { sqlite.close(); });

function fixture(sourceType = "file") {
  const account = (username: string) => db.insert(schema.users).values({
    username, status: "approved", role: "user", passwordHash: "fixture-hash",
  }).returning({ id: schema.users.id, username: schema.users.username,
    displayName: schema.users.displayName, role: schema.users.role }).get();
  const owner = account("owner"), editor = account("editor"), outsider = account("outsider");
  const group = db.insert(schema.customerGroups).values({ name: "合成客户", normalizedName: "fixture" }).returning().get();
  const project = (code: string) => {
    const { id: projectId } = db.insert(schema.projects).values({
      code, name: "项目" + code, customerGroupId: group.id, accessLevel: "restricted", ownerUserId: owner.id,
    }).returning().get();
    db.insert(schema.projectMembers).values([
      { projectId, userId: owner.id, role: "owner", createdBy: owner.id },
      { projectId, userId: editor.id, role: "fde", createdBy: owner.id },
    ]).run();
    return projectId;
  };
  const projectId = project("A"), other = project("B");
  const storageKey = projectId + "/" + randomUUID() + ".md";
  const source = db.insert(schema.sourceDocuments).values({
    projectId, customerGroupId: group.id, sourceType, title: "旧展示名.md", materialStage: "需求分析",
    storageKey, originalFileName: "原件.md", fileSha256: digest, fileSize: bytes.length, mimeType: "text/markdown",
    summary: "保留原摘要", occurredAt: new Date(), createdBy: owner.id,
  }).returning().get();
  const target = { projectId, sourceDocumentId: source.id };
  const request = { ...target, expectedProjectVersion: 0, expectedVersion: 0, operationId: randomUUID() };
  return { owner, editor, outsider, other, source, target, request };
}

function snapshot() {
  return {
    projects: db.select().from(schema.projects).all(),
    sources: db.select().from(schema.sourceDocuments).all(),
    events: db.select().from(schema.projectEvents).all(),
    audit: db.select().from(schema.auditLogs).all(),
    outbox: db.select().from(schema.domainOutbox).all(),
  };
}

it("keeps writes isolated even if a caller adds the tool to a test registry", async () => {
  const { editor, request } = fixture();
  expect(projectMcpLibraryWriteTools.map(t => t.name)).toEqual(["update_project_file_metadata"]);
  expect(tool.requiredScope).toBe("project:write");
  expect(projectTools.map(t => t.name)).not.toContain(tool.name);
  expect(projectTools.map(t => t.name)).not.toContain("upload_project_file");
  const registry = createToolRegistry([...projectTools, tool]);
  const actor = { user: editor, tokenId: 1, scopes: ["project:read" as const] };
  expect(registry.list(actor, "rpc").map(t => t.name)).toEqual(projectQueryNames);
  await expect(registry.call(actor, "rpc", tool.name, { ...request, title: "不可写" }))
    .rejects.toMatchObject({ code: "FORBIDDEN" });
  const { events, audit } = snapshot();
  expect(events).toEqual([]);
  expect(audit).toMatchObject([
    { action: "mcp.operation", source: "agent", afterJson: { transport: "rpc", tool: "tools/list", outcome: "success" } },
    { action: "mcp.operation", source: "agent", afterJson: { transport: "rpc", tool: tool.name, outcome: "denied" } },
  ]);
  expect(JSON.stringify(audit)).not.toContain(request.operationId);
  expect(JSON.stringify(audit)).not.toContain("不可写");
});

// The project-side tool is invoked directly in these tests, without changing PAT scopes or public registration.
it.each(["file", "upload"])("renames and reclassifies %s atomically, keeping the original and its business link intact", async sourceType => {
  const { editor, owner, source, request, target } = fixture(sourceType);
  const { projectId } = target;
  const root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-metadata-"));
  await mkdir(path.join(root, String(projectId)));
  await writeFile(path.join(root, source.storageKey!), bytes);
  const link = db.insert(schema.projectProgressUpdates).values({
    ...target, title: "关联进展", createdBy: owner.id, occurredAt: new Date(),
  }).returning().get();
  const query = (name: string, args: Record<string, unknown>) =>
    projectTools.find(t => t.name === name)!.execute(owner, args);
  const list = (search: string) => query("list_project_files", { projectId, search });
  expect(await list("旧展示")).toMatchObject({
    items: [target], counts: { total: 1, stages: { 需求分析: 1, 程序开发: 0 } },
  });
  const response = await tool.execute(editor, { ...request, title: "新版", materialStage: "程序开发" });
  const fields = { sourceDocumentId: source.id, name: "新版.md", size: bytes.length, stage: "程序开发" };
  expect(response).toMatchObject({
    ok: true, projectId, operationId: request.operationId,
    result: { ...fields, version: 1, projectVersion: 1, replayed: false },
  });
  expect(JSON.stringify(response)).not.toMatch(/storageKey|fileSha256|保留原摘要|合成测试资料|原件\.md/);
  expect(JSON.stringify(response)).not.toContain(source.storageKey!);
  expect(await list("旧展示")).toMatchObject({ items: [] });
  const workbench = listLibrarySources(owner, { projectId, includeArchived: false });
  expect(workbench.counts).toMatchObject({ total: 1, stages: { 需求分析: 0, 程序开发: 1 } });
  expect(await list("新版")).toMatchObject({ items: [fields], counts: workbench.counts });
  expect(await query("get_project_file", target)).toMatchObject(fields);
  expect(await downloadLibraryOriginal(source.id, root, async () => owner)).toMatchObject({
    name: source.originalFileName, bytes, sha256: digest,
  });
  expect(db.select().from(schema.projectProgressUpdates).all()).toEqual([link]);
  const saved = snapshot();
  expect(saved.sources).toEqual([{ ...source, title: fields.name, materialStage: fields.stage, version: 1, updatedAt: expect.any(Date) }]);
  expect(saved.projects.find(row => row.id === projectId)).toMatchObject({ version: 1, memoryRevision: 1 });
  expect(saved.events.filter(e => e.actionType === "source.updated")).toMatchObject([{ createdBy: editor.id, targetId: source.id }]);
  expect(saved.audit.filter(e => e.action === "source.updated")).toMatchObject([{ actorUserId: editor.id, entityId: source.id }]);
  expect(saved.outbox).toMatchObject([{ eventType: "source.updated", aggregateId: source.id }]);
});

it("recovers one lost response without rewriting, then rejects an altered request or a revoked editor", async () => {
  const { editor, request, source } = fixture();
  const args = { ...request, title: "新文件" };
  await tool.execute(editor, args); // Discard the response, as a disconnected caller would.
  const once = snapshot();
  expect(once.sources[0].materialStage).toBe(source.materialStage);
  expect(await tool.execute(editor, args)).toMatchObject({ result: { replayed: true, version: 1, name: "新文件.md" } });
  await expect(tool.execute(editor, { ...args, title: "另一个值", expectedVersion: 1, expectedProjectVersion: 1 }))
    .rejects.toBeInstanceOf(TRPCError);
  expect(snapshot()).toEqual(once);
  db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, editor.id)).run();
  await expect(tool.execute(editor, args)).rejects.toBeInstanceOf(TRPCError);
  await expect(tool.execute(editor, { ...args, title: "撤权后", operationId: randomUUID(), expectedVersion: 1, expectedProjectVersion: 1 }))
    .rejects.toBeInstanceOf(TRPCError);
  expect(snapshot()).toEqual(once);
});

it("checks the latest account before both a new write and a replay", async () => {
  const { editor, request } = fixture();
  const args = { ...request, title: "保存文件" };
  await tool.execute(editor, args);
  const once = snapshot();
  const next = { ...args, title: "后续内容", operationId: randomUUID(), expectedVersion: 1, expectedProjectVersion: 1 };
  for (const account of [{ mustChangePassword: true }, { mustChangePassword: false, role: "admin" }]) {
    db.update(schema.users).set(account).where(eq(schema.users.id, editor.id)).run();
    await expect(tool.execute(editor, args)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(tool.execute(editor, next)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(snapshot()).toEqual(once);
  }
});

it("does not replay another actor's receipt or overwrite a later workbench edit", async () => {
  const { owner, editor, request } = fixture();
  const args = { ...request, title: "首版" };
  await tool.execute(editor, args);
  await expect(tool.execute(owner, args)).rejects.toBeInstanceOf(TRPCError);
  updateLibraryMetadata(owner, {
    sourceDocumentId: request.sourceDocumentId, expectedProjectVersion: 1, expectedVersion: 1, title: "人工复核",
  });
  const current = snapshot();
  expect(current.sources[0]).toMatchObject({ version: 2, title: "人工复核.md" });
  await expect(tool.execute(editor, args)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(snapshot()).toEqual(current);
});

it("accepts only one concurrent edit and enforces each version independently", async () => {
  const { owner, editor, request, source } = fixture();
  const results = await Promise.allSettled([
    tool.execute(owner, { ...request, materialStage: "程序开发" }),
    tool.execute(editor, { ...request, operationId: randomUUID(), materialStage: "原型设计" }),
  ]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(r => r.status === "rejected")).toMatchObject([{ reason: { code: "CONFLICT" } }]);
  const once = snapshot();
  expect(once.sources[0]).toMatchObject({ title: source.title, version: 1 });
  for (const [expectedVersion, expectedProjectVersion] of [[0, 1], [1, 0]]) {
    await expect(tool.execute(editor, { ...request, operationId: randomUUID(), expectedVersion, expectedProjectVersion, title: "覆盖" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
  }
  expect(snapshot()).toEqual(once);
});

it("rejects forged inputs, invalid fields, name collisions and a file in a different editable project", async () => {
  const { editor, request, other, source } = fixture();
  db.insert(schema.sourceDocuments).values({
    projectId: source.projectId, customerGroupId: source.customerGroupId, createdBy: editor.id, occurredAt: new Date(),
    sourceType: "file", title: "Duplicate", originalFileName: "other.md",
  }).run();
  const before = snapshot();
  for (const changes of [
    {}, { title: " " }, { title: "fake.pdf" }, { title: "../bad" }, { title: "文".repeat(201) },
    { materialStage: "无效阶段" }, { title: "duplicate.MD" }, { title: "标题", operationId: "invalid" },
    { title: "标题", role: "admin" }, { title: "标题", storageKey: "forged" }, { title: "标题", summary: "夹带字段" },
    { title: "标题", projectId: other }, { title: "标题", sourceDocumentId: 99999 },
  ]) {
    await expect(tool.execute(editor, { ...request, ...changes })).rejects.toBeInstanceOf(TRPCError);
  }
  expect(snapshot()).toEqual(before);
});

it("blocks non-editors, disabled accounts, archived sources and disabled project writes", async () => {
  const { editor, owner, outsider, source, request } = fixture();
  const args = { ...request, title: "受保护" };
  const before = snapshot();
  await expect(tool.execute(outsider, args)).rejects.toBeInstanceOf(TRPCError);
  db.update(schema.projectMembers).set({ role: "observer" }).where(eq(schema.projectMembers.userId, editor.id)).run();
  await expect(tool.execute(editor, args)).rejects.toBeInstanceOf(TRPCError);
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, owner.id)).run();
  await expect(tool.execute(owner, args)).rejects.toBeInstanceOf(TRPCError);
  expect(snapshot()).toEqual(before);
  db.update(schema.projectMembers).set({ role: "fde" }).where(eq(schema.projectMembers.userId, editor.id)).run();
  for (const key of ["featureProjectMemoryWrite", "featureProjectSpace"]) {
    Object.assign(env, { [key]: false });
    await expect(tool.execute(editor, args)).rejects.toBeInstanceOf(TRPCError);
    Object.assign(env, { [key]: true });
  }
  const where = eq(schema.sourceDocuments.id, source.id);
  for (const patch of [{ sourceType: "note" }, { sourceType: "file", storageKey: null }, { storageKey: source.storageKey, archivedAt: new Date() }]) {
    db.update(schema.sourceDocuments).set(patch).where(where).run();
    const state = snapshot();
    await expect(tool.execute(editor, args)).rejects.toBeInstanceOf(TRPCError);
    expect(snapshot()).toEqual(state);
  }
});

it("rolls back the source, revision, audit and receipt together if Outbox fails", async () => {
  const { editor, request } = fixture();
  const args = { ...request, title: "重试", materialStage: "软件测试" };
  const before = snapshot();
  sqlite.exec("CREATE TEMP TRIGGER reject_mcp_metadata BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END");
  await expect(tool.execute(editor, args)).rejects.toThrow();
  expect(snapshot()).toEqual(before);
  sqlite.exec("DROP TRIGGER reject_mcp_metadata");
  expect(await tool.execute(editor, args)).toMatchObject({ ok: true, result: { replayed: false, version: 1 } });
});
