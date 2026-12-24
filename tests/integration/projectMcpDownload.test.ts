import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { TRPCError } from "@trpc/server";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { CFB } from "xlsx";
import { libraryExtensions, libraryFileLimit } from "@contracts/libraryUpload";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import * as schema from "@db/schema";
import { changeLibraryEntry } from "../../api/application/project/libraryRecycle";
import { saveLibraryUpload } from "../../api/application/project/libraryUpload";
import { projectMcpDownloadTools } from "../../api/application/project/mcp/libraryDownloadTools";
import { redeemLibraryDownload, requestLibraryDownload } from "../../api/application/project/mcp/libraryTransfer";
import { transferOriginal } from "../../scripts/project-mcp-download/transfer.mjs";
import * as reader from "../../api/core/project/readLibraryOriginal";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { addProjectMember, removeProjectMember } from "../../api/services/projectService";
import { issueAgentToken, resolveAgentToken, revokeAgentToken } from "../../api/services/quoteAgentService";

// Exercise project handlers directly. Public registration and HTTP dispatch are separate.
vi.mock("../../api/queries/connection", async importOriginal => {
  const real = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...real, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(), sqlite = getSqliteClient();
const original = { projectFileRoot: env.projectFileRoot, featureProjectSpace: env.featureProjectSpace };
const [tool] = projectMcpDownloadTools;
let root: string;
let operationId = 0;
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT mcp_download");
  root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-download-"));
  Object.assign(env, { projectFileRoot: root, featureProjectSpace: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env, original);
  sqlite.exec("ROLLBACK TO mcp_download; RELEASE mcp_download");
});
afterAll(() => sqlite.close());

function user(username: string, role = "user") {
  return db.insert(schema.users).values({
    username, role, passwordHash: "never-expose-this", status: "approved",
  }).returning().get();
}

// Only a test adapter supplies the trusted context. Resolve the synthetic PAT on each check.
function session(id: number, scope: "project:read" | "quote" = "project:read") {
  const { token, id: tokenId } = issueAgentToken(id, "Download fixture", [scope]);
  const actor = resolveAgentToken(token)!.user;
  function revalidateProjectRead() {
    const current = resolveAgentToken(token);
    if (!current || current.user.id !== actor.id || current.tokenId !== tokenId)
      throw new TRPCError({ code: "UNAUTHORIZED" });
    if (!current.scopes.includes("project:read")) throw new TRPCError({ code: "FORBIDDEN" });
    return current.user;
  }
  return {
    token, actor, context: () => ({ tokenId, operationId: ++operationId, revalidateProjectRead }),
    revoke: () => revokeAgentToken(actor.id, tokenId),
  };
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sample = Buffer.from("\uFEFF  # 原始正文 \r\n末尾空白  \r\n");

function fixture() {
  const owner = user("uploader"), member = user("reader");
  const group = db.insert(schema.customerGroups).values({
    name: "合成项目组", normalizedName: "download-fixture",
  }).returning().get();
  const { id: projectId } = db.insert(schema.projects).values({
    code: "MCP-402", name: "合成项目", customerGroupId: group.id,
    ownerUserId: owner.id, accessLevel: "restricted",
  }).returning().get();
  db.insert(schema.projectMembers).values({
    projectId, userId: owner.id, role: "owner", createdBy: owner.id,
  }).run();
  const membership = db.insert(schema.projectMembers).values({
    projectId, userId: member.id, role: "observer", createdBy: owner.id,
  }).returning().get();
  const client = session(member.id);
  return { owner, member, membership, client, projectId, group };
}

async function originalFile(bytes = sample) {
  const f = fixture();
  const { projectId, owner, client } = f;
  const storageKey = projectId + "/" + randomUUID() + ".md";
  const target = path.join(root, storageKey);
  await mkdir(path.dirname(target));
  await writeFile(target, bytes);
  const row = db.insert(schema.sourceDocuments).values({
    projectId, customerGroupId: f.group.id, createdBy: owner.id, occurredAt: new Date(),
    sourceType: "file", title: "不同的展示名", contentText: "解析内容不可替代原件",
    storageKey, originalFileName: "中文 原件 (1)'号.MD", fileSize: bytes.length, fileSha256: sha256(bytes),
  }).returning().get();
  const input = { projectId, sourceDocumentId: row.id };
  const change = (patch: Partial<typeof row>) =>
    db.update(schema.sourceDocuments).set(patch).where(eq(schema.sourceDocuments.id, row.id)).run();
  const issue = (who = client) => requestLibraryDownload(who.actor, input, who.context());
  const pickup = (ticket: string, who = client, signal = new AbortController().signal) =>
    redeemLibraryDownload(who.actor, { ticket }, who.context(), signal);
  return { ...f, row, input, target, change, issue, pickup };
}

function audit() {
  return db.select().from(schema.auditLogs)
    .where(like(schema.auditLogs.action, "project.mcp_download.%")).orderBy(schema.auditLogs.id).all();
}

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
  md: sample, txt: Buffer.from("\uFEFF  原始文本\r\n", "utf16le"),
  html: Buffer.from("<!doctype html><html><script>window.synthetic=1</script></html>"),
  png: canvas.toBuffer("image/png"), jpg: canvas.toBuffer("image/jpeg"),
  jpeg: canvas.toBuffer("image/jpeg"), webp: canvas.toBuffer("image/webp"),
  mp3: Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)]),
  zip: container("fixture.txt", true),
};

it.each(libraryExtensions)("returns uploaded %s bytes under their original name to a second member", async ext => {
  const { projectId, owner, client } = fixture();
  const fileName = "中文 原件 (1)'号." + ext.toUpperCase();
  const bytes = formats[ext];
  const form = new FormData();
  form.set("projectId", String(projectId));
  form.set("expectedProjectVersion", "0");
  form.set("occurredAt", new Date().toISOString());
  form.set("title", "展示名不用于下载");
  form.set("file", new File([new Uint8Array(bytes)], fileName));
  const { item } = await saveLibraryUpload(owner, form, root);
  const input = { projectId, sourceDocumentId: item.id };
  const grant = await requestLibraryDownload(client.actor, input, client.context());
  expect(grant).toEqual({
    ...input, status: "issued", fileName, fileSize: bytes.length, sha256: sha256(bytes),
    version: item.version, ticket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: expect.any(String),
  });
  const file = await redeemLibraryDownload(client.actor, { ticket: grant.ticket }, client.context(), new AbortController().signal);
  file.finish("server_finished");
  expect(file).toMatchObject({ fileName, fileSize: bytes.length, sha256: grant.sha256, version: item.version });
  expect(Buffer.from(file.bytes).equals(bytes)).toBe(true);
});

it("hands a synthetic file from the project tool to the real helper through a test-only HTTP adapter", async () => {
  const { input, client, row } = await originalFile();
  const directory = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-receipt-"));
  const origin = "https://fixture.invalid";
  const result = await transferOriginal({
    origin, input, directory, token: client.token, onConflict: async () => "cancel",
  }, async (url, req) => {
    const bearer = new Headers(req.headers).get("Authorization");
    if (bearer !== "Bearer " + client.token) return new Response(null, { status: 401 });
    const body = JSON.parse(String(req.body));
    if (url === origin + "/api/mcp/rpc") {
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize")
        return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method !== "tools/call" || body.params.name !== tool.name) return new Response(null, { status: 400 });
      const grant = await tool.execute(client.actor, body.params.arguments, client.context());
      return reply({ content: [{ type: "text", text: JSON.stringify(grant) }], isError: false });
    }
    if (url !== origin + "/api/mcp/project-files/redeem") return new Response(null, { status: 404 });
    const file = await redeemLibraryDownload(client.actor, body, client.context(), req.signal!);
    const response = new Response(new Uint8Array(file.bytes), { headers: {
      "Content-Type": "application/octet-stream", "Content-Length": String(file.fileSize),
      "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.fileName),
      "X-File-Size": String(file.fileSize), "X-File-Version": String(file.version), "X-File-SHA256": file.sha256,
    } });
    file.finish("stream_closed");
    return response;
  });
  expect(result).toEqual({ fileName: row.originalFileName, fileSize: sample.length, sha256: sha256(sample) });
  expect(await readFile(path.join(directory, result.fileName))).toEqual(sample);
});

it("verifies exactly 50 MiB and refuses oversized metadata without opening the file", async () => {
  const bytes = Buffer.alloc(libraryFileLimit, 65);
  const f = await originalFile(bytes);
  const read = vi.spyOn(reader, "readLibraryOriginal");
  const grant = await f.issue();
  expect(read).not.toHaveBeenCalled();
  const file = await f.pickup(grant.ticket);
  file.finish("server_finished");
  expect(file.fileSize).toBe(50 * 1024 ** 2);
  expect(bytes.equals(file.bytes)).toBe(true);
  expect(file.sha256).toBe(sha256(bytes));
  f.change({ fileSize: libraryFileLimit + 1 });
  await expect(f.issue()).rejects.toMatchObject({ code: "CONFLICT" });
  expect(read).toHaveBeenCalledTimes(1);
});

it("rejects untrusted identity, unsafe input, quote-only grants and disabled project space", async () => {
  const { input, client, owner, issue, member } = await originalFile();
  const { actor } = client;
  expect(tool).toMatchObject({ name: "download_project_file", requiredScope: "project:read" });
  expect(tool.inputSchema).toMatchObject({ additionalProperties: false, required: ["projectId", "sourceDocumentId"] });
  for (const patch of [{ tokenId: 1 }, { userId: owner.id }, { url: "https://fixture.invalid" }, { path: "../x" },
    { projectId: "1" }, { sourceDocumentId: 0 }, { sourceDocumentId: 1.5 }, { projectId: Number.MAX_SAFE_INTEGER + 1 }]) {
    await expect(tool.execute(actor, { ...input, ...patch }, client.context())).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }
  await expect(tool.execute(actor, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(tool.execute(actor, input, { ...client.context(), tokenId: 0 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(tool.execute(actor, input, session(owner.id).context())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(issue(session(member.id, "quote"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  Object.assign(env, { featureProjectSpace: false });
  await expect(issue()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  expect(audit()).toEqual([]);
});

it("keeps internal project visibility separate from raw access and checks document ownership", async () => {
  const f = await originalFile();
  const outside = session(user("outsider").id);
  const other = db.insert(schema.projects).values({
    code: "OTHER", name: "其他项目", customerGroupId: f.group.id,
    ownerUserId: f.owner.id, accessLevel: "internal",
  }).returning().get();
  const admin = session(user("admin", "admin").id);
  await expect(f.issue(outside)).rejects.toMatchObject({ code: "FORBIDDEN" });
  db.update(schema.projects).set({ accessLevel: "internal" }).where(eq(schema.projects.id, f.projectId)).run();
  await expect(f.issue(outside)).rejects.toMatchObject({ code: "FORBIDDEN" });
  for (const patch of [{ projectId: other.id }, { sourceDocumentId: 100000 }]) {
    await expect(requestLibraryDownload(admin.actor, { ...f.input, ...patch }, admin.context()))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  }
  const grant = await f.issue(admin);
  (await f.pickup(grant.ticket, admin)).finish("server_finished");
  f.change({ storageKey: other.id + "/wrong.md" });
  await expect(f.issue(admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("rejects unverifiable legacy metadata but accepts a valid uppercase registered digest", async () => {
  const f = await originalFile();
  for (const originalFileName of ["CON.txt", "报价?.pdf", "LPT1.txt", "... .txt", "x|y.md"]) {
    f.change({ originalFileName });
    await expect(f.issue()).rejects.toMatchObject({ code: "CONFLICT" });
  }
  f.change({ originalFileName: f.row.originalFileName, version: -1 });
  await expect(f.issue()).rejects.toMatchObject({ code: "CONFLICT" });
  f.change({ version: f.row.version });
  expect(audit()).toEqual([]);
  for (const patch of [{ originalFileName: null }, { originalFileName: "../wrong.md" },
    { originalFileName: "file.exe" }, { fileSize: null }, { fileSha256: null }, { fileSha256: "bad" }]) {
    f.change({ originalFileName: f.row.originalFileName, fileSize: f.row.fileSize, fileSha256: f.row.fileSha256, ...patch });
    await expect(f.issue()).rejects.toMatchObject({ code: "CONFLICT" });
  }
  f.change({ fileSha256: sha256(sample).toUpperCase() });
  const grant = await f.issue();
  expect(grant.sha256).toBe(sha256(sample));
  (await f.pickup(grant.ticket)).finish("server_finished");
});

it("binds a grant to its account and token, consumes once and audits only safe correlation fields", async () => {
  const f = await originalFile();
  const { client, input } = f;
  const request = client.context();
  const grant = await tool.execute(client.actor, input, request);
  await expect(f.pickup(grant.ticket, session(f.owner.id))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(f.pickup(grant.ticket, session(f.member.id))).rejects.toMatchObject({ code: "FORBIDDEN" });
  const injected = { ticket: grant.ticket, projectId: 42 };
  await expect(redeemLibraryDownload(client.actor, injected, client.context(), new AbortController().signal))
    .rejects.toMatchObject({ code: "BAD_REQUEST" });
  const pickup = client.context();
  const [first, duplicate] = await Promise.allSettled([
    redeemLibraryDownload(client.actor, { ticket: grant.ticket }, pickup, new AbortController().signal),
    f.pickup(grant.ticket),
  ]);
  if (first.status !== "fulfilled") throw first.reason;
  first.value.finish("server_finished");
  first.value.finish("cancelled");
  expect(duplicate).toMatchObject({ status: "rejected", reason: { code: "FORBIDDEN" } });
  await expect(f.pickup(grant.ticket)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const rows = audit();
  expect(rows.map(x => x.action)).toEqual(["issued", "prepared", "server_finished"].map(s => "project.mcp_download." + s));
  for (const [index, entry] of rows.entries()) {
    expect(entry).toMatchObject({
      actorUserId: f.member.id, source: "agent", entityType: "project", entityId: f.projectId,
      afterJson: { sourceDocumentId: f.row.id, version: f.row.version, requestOperationId: request.operationId,
        operationId: index ? pickup.operationId : request.operationId },
    });
  }
  const text = JSON.stringify(rows);
  for (const value of [root, f.row.storageKey!, f.row.originalFileName!, client.token, grant.ticket,
    sha256(Buffer.from(grant.ticket)), grant.sha256, "原始正文", "解析内容"]) expect(text.includes(value)).toBe(false);
  expect(db.select().from(schema.projects).get()?.version).toBe(0);
  expect(db.select().from(schema.sourceDocuments).get()).toEqual(f.row);
});

it("rejects a previous membership even if the same user rejoins", async () => {
  const f = await originalFile();
  const old = await f.issue();
  await removeProjectMember(f.owner, { projectId: f.projectId, memberId: f.membership.id, expectedProjectVersion: 0 });
  await expect(f.issue()).rejects.toMatchObject({ code: "FORBIDDEN" });
  await addProjectMember(f.owner, { projectId: f.projectId, userId: f.member.id, role: "observer",
    canViewConfidential: false, expectedProjectVersion: 1 });
  await expect(f.pickup(old.ticket)).rejects.toMatchObject({ code: "CONFLICT" });
  (await f.pickup((await f.issue()).ticket)).finish("server_finished");
});

it("invalidates old grants after recycle and restore, and after permanent removal", async () => {
  const f = await originalFile();
  const old = await f.issue(), whileArchived = await f.issue();
  const target = { projectId: f.projectId, kind: "file" as const, id: String(f.row.id) };
  await changeLibraryEntry(f.owner, { ...target, operationId: randomUUID(), action: "recycle", expectedVersion: 0 });
  await expect(f.issue()).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(f.pickup(whileArchived.ticket)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await changeLibraryEntry(f.owner, { ...target, operationId: randomUUID(), action: "restore", expectedVersion: 1 });
  await expect(f.pickup(old.ticket)).rejects.toMatchObject({ code: "CONFLICT" });
  const current = await f.issue();
  expect(current.version).toBe(2);
  (await f.pickup(current.ticket)).finish("server_finished");
  const beforeRemoval = await f.issue();
  db.delete(schema.sourceDocuments).where(eq(schema.sourceDocuments.id, f.row.id)).run();
  await expect(f.pickup(beforeRemoval.ticket)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it.each([
  ["PAT", "UNAUTHORIZED"], ["account", "UNAUTHORIZED"], ["membership", "FORBIDDEN"],
  ["archive", "FORBIDDEN"], ["version", "CONFLICT"], ["project", "CONFLICT"],
] as const)("rechecks %s after disk I/O and never prepares a stale attachment", async (change, code) => {
  const f = await originalFile();
  const { ticket } = await f.issue();
  const read = reader.readLibraryOriginal;
  const pending = vi.spyOn(reader, "readLibraryOriginal").mockImplementationOnce(async (...args) => {
    const file = await read(...args);
    if (change === "PAT") f.client.revoke();
    if (change === "account") db.update(schema.users).set({ tokenVersion: 1 }).where(eq(schema.users.id, f.member.id)).run();
    if (change === "membership") db.update(schema.projectMembers).set({ leftAt: new Date() })
      .where(eq(schema.projectMembers.id, f.membership.id)).run();
    if (change === "archive") f.change({ archivedAt: new Date() });
    if (change === "version") f.change({ version: f.row.version + 1 });
    if (change === "project") db.update(schema.projects).set({ version: 1 }).where(eq(schema.projects.id, f.projectId)).run();
    return file;
  });
  await expect(f.pickup(ticket)).rejects.toMatchObject({ code });
  expect(pending).toHaveBeenCalledTimes(1);
  const phase = code === "CONFLICT" ? "failed" : "denied";
  expect(audit().map(row => row.action)).toEqual(["project.mcp_download.issued", "project.mcp_download." + phase]);
});

it("rejects same-length corruption, burns the old ticket and allows a fresh verified read", async () => {
  const f = await originalFile();
  const grant = await f.issue();
  await writeFile(f.target, Buffer.alloc(sample.length, 65));
  await expect(f.pickup(grant.ticket)).rejects.toMatchObject({ code: "CONFLICT" });
  await writeFile(f.target, sample);
  await expect(f.pickup(grant.ticket)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const next = await f.pickup((await f.issue()).ticket);
  next.finish("server_finished");
  expect(sha256(next.bytes)).toBe(grant.sha256);
});

it("keeps the per-user slot through an aborted read and until the response finishes", async () => {
  const f = await originalFile();
  const cancelled = await f.issue(), concurrent = await f.issue();
  const controller = new AbortController();
  const read = reader.readLibraryOriginal;
  vi.spyOn(reader, "readLibraryOriginal").mockImplementationOnce(async (...args) => {
    controller.abort();
    await expect(f.pickup(concurrent.ticket)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    return read(...args);
  });
  await expect(f.pickup(cancelled.ticket, f.client, controller.signal)).rejects.toMatchObject({ code: "CLIENT_CLOSED_REQUEST" });
  for (const { ticket } of [cancelled, concurrent])
    await expect(f.pickup(ticket)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const sending = await f.pickup((await f.issue()).ticket);
  await expect(f.pickup((await f.issue()).ticket)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  sending.finish("cancelled");
  const retry = await f.pickup((await f.issue()).ticket);
  retry.finish("server_finished");
  expect(audit().filter(row => row.action === "project.mcp_download.cancelled")).toHaveLength(2);
});

it("fails closed before issue and delivery when audit writes fail, then frees capacity for retry", async () => {
  const f = await originalFile();
  sqlite.exec("CREATE TRIGGER fail_mcp_audit BEFORE INSERT ON audit_logs " +
    "WHEN NEW.action IN ('project.mcp_download.issued','project.mcp_download.prepared') " +
    "BEGIN SELECT RAISE(ABORT, 'synthetic private audit error'); END;");
  for (let attempt = 0; attempt < 4; attempt++)
    await expect(f.issue()).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  sqlite.exec("DROP TRIGGER fail_mcp_audit");
  const grant = await f.issue();
  sqlite.exec("CREATE TRIGGER fail_prepare BEFORE INSERT ON audit_logs " +
    "WHEN NEW.action = 'project.mcp_download.prepared' BEGIN SELECT RAISE(ABORT, 'private error'); END;");
  await expect(f.pickup(grant.ticket)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  sqlite.exec("DROP TRIGGER fail_prepare");
  await expect(f.pickup(grant.ticket)).rejects.toMatchObject({ code: "FORBIDDEN" });
  (await f.pickup((await f.issue()).ticket)).finish("server_finished");
  expect(audit().map(r => r.action)).toEqual(["issued", "failed", "issued", "prepared", "server_finished"]
    .map(phase => "project.mcp_download." + phase));
});
