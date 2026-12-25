import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { libraryExtensions } from "@contracts/libraryUpload";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import * as schema from "@db/schema";
import { createApp } from "../../api/app";
import { listLibrarySources } from "../../api/application/project/libraryMetadata";
import * as originalReader from "../../api/core/project/readLibraryOriginal";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAgentToken, revokeAgentToken } from "../../api/services/quoteAgentService";

// Only substitute the assembly point owned by the MCP integrator and the test database.
// The application, PAT lookup, tool registry, audit, SQL and original-file reader stay real.
vi.mock("../../api/application/mcp/projectTools", async importOriginal => {
  const { projectTools } = await importOriginal<typeof import("../../api/application/mcp/projectTools")>();
  const { projectMcpLibraryTools } = await import("../../api/application/project/mcp/libraryQueries");
  const registered = new Set(projectTools.map(tool => tool.name));
  return { projectTools: [...projectTools, ...projectMcpLibraryTools.filter(tool => !registered.has(tool.name))] };
});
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

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
const { projectFileRoot, featureProjectSpace } = env;
const list = "list_project_files", detail = "get_project_file", read = "read_project_file";
let root: string;

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT mcp_library");
  root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-library-"));
  Object.assign(env, { projectFileRoot: root, featureProjectSpace: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env, { projectFileRoot, featureProjectSpace });
  sqlite.exec("ROLLBACK TO mcp_library; RELEASE mcp_library");
});
afterAll(() => { sqlite.close(); });

function fixture() {
  const account = (username: string) => db.insert(schema.users).values({
    username, displayName: "成员-" + username, passwordHash: "private-hash", role: "user", status: "approved",
  }).returning().get();
  const owner = account("owner"), reader = account("reader"), outsider = account("outsider");
  const group = db.insert(schema.customerGroups).values({ name: "Synthetic", normalizedName: "fixture" }).returning().get();
  const project = (code: string) => db.insert(schema.projects).values({
    code, name: "示例-" + code, customerGroupId: group.id, accessLevel: "restricted", ownerUserId: owner.id,
  }).returning().get().id;
  const projectId = project("A"), other = project("B");
  db.insert(schema.projectMembers).values({ projectId, userId: owner.id, role: "owner", createdBy: owner.id }).run();
  for (const id of [projectId, other]) {
    db.insert(schema.projectMembers).values({ projectId: id, userId: reader.id, role: "developer", createdBy: owner.id }).run();
  }
  function source(changes: Partial<typeof schema.sourceDocuments.$inferInsert> = {}) {
    return db.insert(schema.sourceDocuments).values({
      projectId, customerGroupId: group.id, title: "合成笔记", sourceType: "note", createdBy: owner.id,
      occurredAt: new Date(), contentText: "合成笔记正文", ...changes,
    }).returning().get();
  }
  const pat = issueAgentToken(reader.id, "library", ["project:read"]);
  return { projectId, other, owner, reader, outsider, source, pat, token: pat.token };
}

function rpc(token: string, method: string, params = {}) {
  return app.request("/api/mcp/rpc", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function call(token: string, name: string, args: object, denied = false) {
  const result = await rpc(token, "tools/call", { name, arguments: args });
  expect(result.status).toBe(200);
  const { result: payload } = await result.json();
  expect(payload.isError).toBe(denied);
  const text = payload.content[0].text;
  expect(text).not.toContain(token);
  expect(text).not.toMatch(/private-hash|private-key|storageKey|fileSha256|externalUrl|private-locator|errorMessage|passwordHash|SELECT /);
  if (denied) {
    expect(text).not.toMatch(/合成|正文|示例/);
    return text;
  }
  return JSON.parse(text);
}

function deny(token: string, name: string, args: object) {
  return call(token, name, args, true);
}

it("discovers only scoped tools, rejects forged input and records operations without arguments or answers", async () => {
  const { projectId, reader, token, pat, source } = fixture();
  const args = { projectId, sourceDocumentId: source().id };
  const tools = [list, detail, read];
  const response = await rpc(token, "tools/list");
  const { result } = await response.json();
  const names = result.tools.map((t: { name: string }) => t.name);
  expect(names).toEqual(expect.arrayContaining(["list_projects", "get_project", "list_project_tasks", ...tools]));
  for (const t of result.tools) {
    if (tools.includes(t.name)) expect(t.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
  }
  const quote = issueAgentToken(reader.id, "quote", ["quote"]).token;
  for (const name of tools) {
    const input = name === list ? { projectId } : args;
    await deny(quote, name, input);
    await deny(token, name, { ...input, actorId: reader.id });
    await deny(token, name, { ...input, storageKey: "private-key" });
  }
  await deny(token, list, { projectId, cursor: 0 });
  await deny(token, list, { projectId, format: "exe" });
  await deny(token, read, { ...args, limit: 16001 });
  expect(await call(token, read, args)).toMatchObject({ text: "合成笔记正文" });
  const logs = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "mcp.operation")).all();
  const receipt = logs.find(row => row.afterJson?.tool === read && row.afterJson?.outcome === "success");
  expect(receipt).toMatchObject({ actorUserId: reader.id, entityId: pat.id, afterJson: { transport: "rpc" } });
  expect(logs.find(row => row.id === receipt!.afterJson!.operationId)?.afterJson).toEqual({
    transport: "rpc", tool: read, outcome: "started",
  });
  expect(logs.some(row => row.afterJson?.outcome === "denied")).toBe(true);
  expect(JSON.stringify(logs)).not.toContain(token);
  expect(JSON.stringify(logs)).not.toMatch(/正文|private-key|sourceDocumentId/);
  Object.assign(env, { featureProjectSpace: false });
  await deny(token, list, { projectId });
  await deny(token, detail, args);
  await deny(token, read, args);
  revokeAgentToken(reader.id, pat.id);
  expect((await rpc(token, "tools/list")).status).toBe(401);
});

it("returns all 16 formats and the same active totals as the workbench without opening binary files", async () => {
  const { projectId, other, token, source, reader, owner } = fixture();
  expect(await call(token, list, { projectId })).toMatchObject({ items: [], counts: { total: 0 }, nextCursor: null });
  const rows = libraryExtensions.map((format, i) => source({
    sourceType: "file", title: "简报." + format, originalFileName: "原件." + format, fileSize: 123,
    storageKey: "private-key." + format, materialStage: i % 2 ? "需求分析" : null, contentText: null,
  }));
  source({ archivedAt: new Date() });
  source({ projectId: other });
  const workbench = listLibrarySources(reader, { projectId, includeArchived: false });
  const page = await call(token, list, { projectId, limit: 20 });
  expect(page.counts).toEqual(workbench.counts);
  expect(page.counts).toMatchObject({ total: 16, stages: { 其他: 8, 需求分析: 8 } });
  expect(page.items).toHaveLength(16);
  for (const [i, row] of rows.entries()) {
    const expected = {
      projectId, sourceDocumentId: row.id, name: row.title, format: libraryExtensions[i],
      size: 123, stage: row.materialStage ?? "其他", uploader: owner.displayName, uploadedAt: row.createdAt!.toISOString(),
    };
    expect(page.items[15 - i]).toMatchObject(expected);
    const file = await call(token, detail, { projectId, sourceDocumentId: row.id });
    expect(file).toMatchObject({ ...expected, projectName: "示例-A" });
    expect(file).not.toHaveProperty("text");
    if (!["md", "txt"].includes(expected.format)) {
      expect(file.readMode).toBe("unsupported");
      const result = await call(token, read, { projectId, sourceDocumentId: row.id });
      expect(result).toMatchObject({ status: "unsupported", message: expect.stringMatching(/\S/) });
      expect(result).not.toHaveProperty("text");
    }
  }
});

it("paginates duplicate names by stable ID with independent search, format and stage predicates", async () => {
  const { projectId, token, source } = fixture();
  const file = { sourceType: "file", title: "同名简报.pdf", originalFileName: "简报.pdf", materialStage: "需求分析", contentText: null };
  const earlier = source(file);
  source({ ...file, title: "另一份.pdf" });
  source({ ...file, title: "同名简报.txt", originalFileName: "简报.txt" });
  source({ ...file, materialStage: "原型设计" });
  source({ ...file, archivedAt: new Date() });
  // Put the two matches in different repository scan windows.
  for (let i = 0; i < 101; i++) source({ title: "记录 " + i });
  const later = source(file);
  const input = { projectId, limit: 1, search: "同名", format: "pdf", stage: "需求分析" };
  const first = await call(token, list, input);
  expect(first).toMatchObject({ items: [{ sourceDocumentId: later.id }], nextCursor: later.id, counts: { total: 106 } });
  const second = await call(token, list, { ...input, cursor: first.nextCursor });
  expect(second).toMatchObject({ items: [{ sourceDocumentId: earlier.id }], nextCursor: null });
  expect(second.counts).toEqual(first.counts);
});

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

it.each(["md", "txt"])("reads %s original bytes in contiguous UTF-16 ranges and detects missing or corrupt originals", async format => {
  const { projectId, token, source } = fixture();
  const text = "工".repeat(15999) + "📚中文\r\n" + "完整末段".repeat(4800);
  const bytes = format === "txt" ? Buffer.from("\uFEFF" + text, "utf16le") : Buffer.from(text);
  const key = "private-key." + format;
  const target = path.join(root, key);
  await writeFile(target, bytes);
  const row = source({
    title: "文档." + format, originalFileName: "原件." + format, sourceType: "file", storageKey: key,
    fileSize: bytes.length, fileSha256: sha256(bytes), contentText: "不能用缓存正文代替原件",
  });
  const args = { projectId, sourceDocumentId: row.id };
  const meta = await call(token, detail, args);
  expect(meta.readMode).toBe("text");
  expect(JSON.stringify(meta)).not.toMatch(/📚|不能用缓存正文代替原件/);
  let joined = "", version: string | undefined;
  for (let i = 0; i < 5; i++) {
    const page = await call(token, read, { ...args, offset: joined.length, limit: 16000, version });
    expect(page).toMatchObject({ status: "ok", mode: "text", start: joined.length, version: expect.any(String) });
    expect(page.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    if (i === 0) version = page.version;
    expect(page.version).toBe(version);
    joined += page.text;
    expect(page.end).toBe(joined.length);
    expect(page.done).toBe(page.end === text.length);
    expect(page.nextOffset).toBe(page.done ? null : page.end);
    if (page.done) break;
  }
  expect(joined).toBe(text);
  expect(await call(token, read, { ...args, offset: 1 })).toMatchObject({ status: "version_changed" });
  expect(await call(token, read, { ...args, offset: 16000, version })).toMatchObject({ status: "invalid_offset" });
  await writeFile(target, Buffer.alloc(bytes.length, 65));
  const damaged = await call(token, read, args);
  expect(damaged.status).toBe("unavailable");
  expect(damaged).not.toHaveProperty("text");
  db.update(schema.sourceDocuments).set({ storageKey: "private-key.missing" }).where(eq(schema.sourceDocuments.id, row.id)).run();
  expect(await call(token, read, args)).toMatchObject({ status: "unavailable" });
});

it.each(["revision", "membership", "recycle"])("rejects a %s change during original I/O", async change => {
  const { projectId, token, source, reader } = fixture();
  const bytes = Buffer.from("合成正文");
  const storageKey = "private-key.txt";
  await writeFile(path.join(root, storageKey), bytes);
  const row = source({
    title: "文档.txt", originalFileName: "原件.txt", sourceType: "file", storageKey,
    fileSize: bytes.length, fileSha256: sha256(bytes), contentText: null,
  });
  const actual = originalReader.readLibraryOriginal;
  const spy = vi.spyOn(originalReader, "readLibraryOriginal").mockImplementationOnce(async (...params) => {
    const result = await actual(...params);
    if (change === "membership") {
      db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, reader.id)).run();
    } else {
      db.update(schema.sourceDocuments).set({ version: 2, archivedAt: change === "recycle" ? new Date() : null })
        .where(eq(schema.sourceDocuments.id, row.id)).run();
    }
    return result;
  });
  const args = { projectId, sourceDocumentId: row.id };
  if (change === "revision") {
    const stale = await call(token, read, args);
    expect(stale.status).toBe("version_changed");
    expect(stale).not.toHaveProperty("text");
  } else {
    await deny(token, read, args);
  }
  expect(spy).toHaveBeenCalledOnce();
});

it("exposes only approved current extraction text and overlapping public locators, never starting a job", async () => {
  const { projectId, token, source } = fixture();
  const digest = sha256(Buffer.from("synthetic"));
  const row = source({
    sourceType: "file", title: "报告.pdf", originalFileName: "报告.pdf", storageKey: "private-key.pdf",
    fileSha256: digest, contentText: null,
  });
  const args = { projectId, sourceDocumentId: row.id };
  const first = { kind: "pdf", page: 1, start: 0, end: 3 };
  const second = { kind: "pdf", page: 2, start: 3, end: 6 };
  function extract(version: number, patch: Partial<typeof schema.sourceDocumentExtractions.$inferInsert> = {}) {
    db.insert(schema.sourceDocumentExtractions).values({
      sourceDocumentId: row.id, version, status: "ready", parserType: "pdf_text", parserVersion: "fixture",
      fileSha256: digest, contentText: "第一页第二页", characterCount: 6,
      locatorJson: { items: [{ ...first, path: "private-locator" }, second] }, ...patch,
    }).run();
  }
  extract(1);
  expect(await call(token, detail, args)).toMatchObject({ readMode: "extraction" });
  const page = await call(token, read, { ...args, limit: 3 });
  expect(page).toMatchObject({ mode: "extraction", text: "第一页", nextOffset: 3, untrusted: true });
  expect(page.locators).toEqual([first]);
  const next = { ...args, offset: page.nextOffset, version: page.version };
  expect(await call(token, read, next)).toMatchObject({ text: "第二页", locators: [second], done: true });

  extract(2, { status: "needs_review", requiresReview: 1 });
  expect(await call(token, read, next)).toMatchObject({ status: "version_changed" });
  expect(await call(token, read, args)).toMatchObject({ status: "unsupported" });
  extract(3, { status: "confirmed", requiresReview: 1 });
  expect(await call(token, read, args)).toMatchObject({ text: "第一页第二页" });
  expect(await call(token, read, next)).toMatchObject({ status: "version_changed" });
  const stale = [{ fileSha256: "other" }, { status: "failed" }, { status: "pending" }, { contentText: "" }, { requiresReview: 1 }];
  for (const [i, patch] of stale.entries()) {
    extract(4 + i, patch);
    const result = await call(token, read, args);
    expect(result.status).toBe("unsupported");
    expect(result).not.toHaveProperty("text");
  }
  expect(db.select().from(schema.backgroundJobs).all()).toEqual([]);
  expect(db.select().from(schema.sourceDocuments).all()).toEqual([row]);
  expect(db.select().from(schema.sourceDocumentExtractions).all()).toHaveLength(3 + stale.length);
});

it("continues legacy sheet locators beyond the last text range without repeating content", async () => {
  const { projectId, token, source } = fixture();
  const digest = sha256(Buffer.from("sheet"));
  const row = source({
    sourceType: "file", title: "清单.xls", originalFileName: "清单.xls", storageKey: "private-key.xls",
    fileSha256: digest, contentText: null,
  });
  const args = { projectId, sourceDocumentId: row.id };
  const items = Array.from({ length: 51 }, (_, i) => ({ kind: "spreadsheet", sheet: "合成", range: "A" + (i + 1) }));
  db.insert(schema.sourceDocumentExtractions).values({
    sourceDocumentId: row.id, status: "ready", parserType: "spreadsheet", parserVersion: "fixture",
    fileSha256: digest, contentText: "合成表格", locatorJson: { items },
  }).run();
  const full = await call(token, read, args);
  expect(full).toMatchObject({ text: "合成表格", done: true, nextLocatorOffset: 50, locatorsTruncated: true });
  const more = await call(token, read, { ...args, locatorOffset: full.nextLocatorOffset, version: full.version });
  expect(more).not.toHaveProperty("text");
  expect(more.nextLocatorOffset).toBeNull();
  expect([...full.locators, ...more.locators]).toEqual(items);
});

it("separates metadata access from content access and rechecks the account, project and member on every call", async () => {
  const { projectId, token, source, outsider, other, reader, owner } = fixture();
  const guest = issueAgentToken(outsider.id, "outsider", ["project:read"]).token;
  const args = { projectId, sourceDocumentId: source().id };
  await deny(guest, list, { projectId });
  for (const name of [detail, read]) {
    const hidden = await deny(guest, name, args);
    expect(await deny(token, name, { projectId: other, sourceDocumentId: args.sourceDocumentId })).toBe(hidden);
    expect(await deny(token, name, { projectId, sourceDocumentId: 99999 })).toBe(hidden);
  }
  db.update(schema.projects).set({ accessLevel: "internal" }).where(eq(schema.projects.id, projectId)).run();
  expect(await call(guest, detail, args)).toMatchObject({ readMode: "metadata_only" });
  await deny(guest, read, args);
  const file = source({ sourceType: "file", title: "公开名称", originalFileName: "私有原件.txt", storageKey: "private-key" });
  expect(JSON.stringify(await call(guest, list, { projectId }))).not.toMatch(/合成笔记正文|私有原件/);
  expect(await call(guest, detail, { projectId, sourceDocumentId: file.id })).toMatchObject({
    readMode: "metadata_only", name: "公开名称",
  });
  const page = await call(token, read, { ...args, limit: 2 });
  const next = { ...args, offset: page.nextOffset, version: page.version };
  const ownerToken = issueAgentToken(owner.id, "owner", ["project:read"]).token;
  expect(await call(ownerToken, read, next)).toMatchObject({ status: "version_changed" });
  db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, reader.id)).run();
  await deny(token, read, next);
  expect(await call(token, detail, args)).toMatchObject({ readMode: "metadata_only" });
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, reader.id)).run();
  expect((await rpc(token, "tools/call", { name: read, arguments: next })).status).toBe(401);
});

it("stops old continuations after changes or recycling and refuses removed records", async () => {
  const { projectId, token, source, reader } = fixture();
  const args = { projectId, sourceDocumentId: source().id };
  const target = eq(schema.sourceDocuments.id, args.sourceDocumentId);
  const page = await call(token, read, { ...args, limit: 2 });
  const next = { ...args, offset: page.nextOffset, version: page.version };
  db.update(schema.sourceDocuments).set({ contentText: "新正文", version: 1 }).where(target).run();
  const stale = await call(token, read, next);
  expect(stale).toMatchObject({ status: "version_changed", message: expect.stringMatching(/\S/) });
  expect(stale).not.toHaveProperty("text");
  const current = await call(token, read, { ...args, limit: 1 });
  const resume = { ...args, offset: current.nextOffset, version: current.version };
  db.update(schema.sourceDocuments).set({ archivedAt: new Date(), version: 2 }).where(target).run();
  expect(await call(token, list, { projectId })).toMatchObject({ items: [], counts: { total: 0 } });
  await deny(token, detail, args);
  await deny(token, read, resume);
  const membership = eq(schema.projectMembers.userId, reader.id);
  db.update(schema.projectMembers).set({ leftAt: new Date() }).where(membership).run();
  db.update(schema.sourceDocuments).set({ archivedAt: null, version: 3 }).where(target).run();
  await deny(token, read, args);
  db.update(schema.projectMembers).set({ leftAt: null }).where(membership).run();
  expect(await call(token, read, resume)).toMatchObject({ status: "version_changed" });
  expect(await call(token, read, args)).toMatchObject({ text: "新正文" });
  db.delete(schema.sourceDocuments).where(target).run();
  await deny(token, detail, args);
  await deny(token, read, resume);
});
