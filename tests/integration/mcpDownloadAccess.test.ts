import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import * as schema from "@db/schema";
import { transferOriginal } from "../../scripts/project-mcp-download/transfer.mjs";
import * as reader from "../../api/core/project/readLibraryOriginal";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAgentToken, revokeAgentToken } from "../../api/services/quoteAgentService";
import { createApp } from "../../api/app";
import { EventEmitter } from "node:events";
import type { HttpBindings } from "@hono/node-server";
import type { DownloadGrant } from "@contracts/projectMcpDownload";

const app = createApp();
const origin = "https://fixture.invalid";
const endpoint = origin + "/api/mcp/project-files/redeem";
const name = "download_project_file";
const headers = (token: string) => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });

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
const original = { projectFileRoot: env.projectFileRoot, featureProjectSpace: env.featureProjectSpace, featureProjectMcpDownload: env.featureProjectMcpDownload };
let root: string;
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT mcp_download");
  root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-download-"));
  Object.assign(env, { projectFileRoot: root, featureProjectSpace: true, featureProjectMcpDownload: true });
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

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sample = Buffer.from("\uFEFF  # 原始正文 \r\n末尾空白  \r\n");

async function fixture() {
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
  db.insert(schema.projectMembers).values({
    projectId, userId: member.id, role: "observer", createdBy: owner.id,
  }).returning().get();
  const storageKey = projectId + "/" + randomUUID() + ".md";
  await mkdir(path.join(root, String(projectId)));
  await writeFile(path.join(root, storageKey), sample);
  const row = db.insert(schema.sourceDocuments).values({
    projectId, customerGroupId: group.id, createdBy: owner.id, occurredAt: new Date(),
    sourceType: "file", title: "展示名", contentText: "解析内容", storageKey,
    originalFileName: "中文 原件 (1)'号.MD", fileSize: sample.length, fileSha256: sha256(sample),
  }).returning().get();
  const input = { projectId, sourceDocumentId: row.id };
  const { token, id } = issueAgentToken(member.id, "fixture", ["project:read"]);
  async function rpc(method: string, params: object, pat = token) {
    const response = await app.request(origin + "/api/mcp/rpc", {
      method: "POST", headers: headers(pat), body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(response.status).toBe(200);
    return (await response.json() as { result: {
      isError: boolean; content: { text: string }[]; tools: { name: string }[];
    } }).result;
  }
  const call = (pat = token, args: object = input) => rpc("tools/call", { name, arguments: args }, pat);
  const issue = async () => {
    const result = await call();
    expect(result.isError).toBe(false);
    return JSON.parse(result.content[0]!.text) as DownloadGrant;
  };
  return { input, owner, member, row, token, id, rpc, call, issue };
}

function redeem(token: string, ticket: string, outgoing?: EventEmitter) {
  return app.request(endpoint, {
    method: "POST", headers: headers(token), body: JSON.stringify({ ticket }),
  }, outgoing ? { outgoing } as unknown as HttpBindings : undefined);
}

function receipts() {
  return db.select().from(schema.auditLogs).orderBy(schema.auditLogs.id).all()
    .filter(r => r.action === "mcp.operation" || r.action.startsWith("project.mcp_download."));
}

it("uses the real helper, authenticated RPC, pickup route and verified local save", async () => {
  const { input, token, row, member, id } = await fixture();
  const directory = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "mcp-saved-"));
  const result = await transferOriginal({ origin, input, token, directory, onConflict: async () => "cancel" },
    async (url, options) => app.request(url, options));
  expect(result).toEqual({ fileName: row.originalFileName, fileSize: sample.length, sha256: sha256(sample) });
  expect(await readFile(path.join(directory, result.fileName))).toEqual(sample);
  const rows = receipts();
  const ops = rows.filter(r => r.action === "mcp.operation");
  expect(ops).toHaveLength(4);
  expect(ops.every(r => r.actorUserId === member.id && r.entityId === id)).toBe(true);
  expect(ops.map(r => r.afterJson)).toEqual([
    { tool: name, transport: "rpc", outcome: "started" },
    { tool: name, transport: "rpc", outcome: "success", operationId: ops[0]!.id },
    { tool: "redeem_project_file", transport: "rest", outcome: "started" },
    { tool: "redeem_project_file", transport: "rest", outcome: "success", operationId: ops[2]!.id },
  ]);
  expect(rows.find(r => r.action === "project.mcp_download.stream_closed")?.afterJson)
    .toMatchObject({ requestOperationId: ops[0]!.id, operationId: ops[2]!.id });
});

it("gates discovery, direct calls and pickup without changing other tools or accepting caller identity", async () => {
  const { token, input, member, rpc, call, issue } = await fixture();
  const quote = issueAgentToken(member.id, "quote", ["quote"]).token;
  const list = async (pat: string) => (await rpc("tools/list", {}, pat)).tools.map(t => t.name);
  expect((await list(token)).filter(n => n === name)).toHaveLength(1);
  expect(await list(quote)).not.toContain(name);
  expect(await list(quote)).toContain("list_quote_baselines");
  expect((await call(quote)).isError).toBe(true);
  for (const extra of [{ tokenId: 1 }, { operationId: 2 }, { userId: 3 }, { path: "/tmp" }])
    expect((await call(token, { ...input, ...extra })).isError).toBe(true);
  const { ticket } = await issue();
  expect((await redeem(quote, ticket)).status).toBe(403);
  env.featureProjectMcpDownload = false;
  expect(await list(token)).not.toContain(name);
  expect(await list(token)).toContain("get_project");
  expect((await call()).isError).toBe(true);
  expect((await redeem(token, ticket)).status).toBe(403);
  env.featureProjectMcpDownload = true;
  await (await redeem(token, ticket)).arrayBuffer();
});

it("binds the ticket to the exact PAT and account, rejects replay and keeps audit data minimal", async () => {
  const { token, owner, member, issue, row } = await fixture();
  const grant = await issue();
  for (const userId of [owner.id, member.id]) {
    const other = issueAgentToken(userId, "other", ["project:read"]);
    expect((await redeem(other.token, grant.ticket)).status).toBe(403);
  }
  const res = await redeem(token, grant.ticket);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87%20%E5%8E%9F%E4%BB%B6%20%281%29%27%E5%8F%B7.MD");
  expect(res.headers.get("cache-control")).toBe("private, no-store, no-transform");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("content-encoding")).toBeNull();
  expect(Buffer.from(await res.arrayBuffer())).toEqual(sample);
  expect((await redeem(token, grant.ticket)).status).toBe(403);
  const log = JSON.stringify(receipts());
  for (const secret of [token, grant.ticket, grant.sha256, grant.fileName, row.storageKey!, root, "原始正文"])
    expect(log.includes(secret)).toBe(false);
});

it("rejects invalid pickup envelopes before consuming a ticket and counts streamed bytes", async () => {
  const { token, issue } = await fixture();
  const { ticket } = await issue();
  const body = JSON.stringify({ ticket });
  const post = (data = body, extra = {}, suffix = "") => app.request(endpoint + suffix, {
    method: "POST", headers: { ...headers(token), ...extra }, body: data,
  });
  expect((await post(body, { Authorization: "", Cookie: "session=fixture" })).status).toBe(401);
  expect((await post(body, { Origin: "https://other.invalid" })).status).toBe(403);
  expect((await post(body, { Range: "bytes=1-3" })).status).toBe(400);
  expect((await post(body, {}, "?x=1")).status).toBe(400);
  for (const data of [body.slice(0, -1) + "," + body.slice(1), JSON.stringify({ ticket, extra: 1 }), "null"])
    expect((await post(data)).status).toBe(400);
  const chunks = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.enqueue(new Uint8Array(1025 - body.length).fill(32));
      controller.close();
    },
  });
  const init = { method: "POST", headers: headers(token), body: chunks, duplex: "half" };
  expect((await app.request(new Request(endpoint, init))).status).toBe(400);
  expect(Buffer.from(await (await post(body.padEnd(1024))).arrayBuffer())).toEqual(sample);
});

it("rechecks the PAT after disk I/O and never returns bytes after revocation", async () => {
  const { token, id, member, issue } = await fixture();
  const { ticket } = await issue();
  const read = reader.readLibraryOriginal;
  vi.spyOn(reader, "readLibraryOriginal").mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    revokeAgentToken(member.id, id);
    return result;
  });
  const res = await redeem(token, ticket);
  expect(res.status).toBe(401);
  expect(await res.text()).not.toContain("原始正文");
  expect((await redeem(token, ticket)).status).toBe(401);
});

it("rejects stale revisions and disabled project space", async () => {
  const { issue, token, row } = await fixture();
  const { ticket } = await issue();
  db.update(schema.sourceDocuments).set({ version: row.version + 1 }).where(eq(schema.sourceDocuments.id, row.id)).run();
  expect((await redeem(token, ticket)).status).toBe(409);
  const next = await issue();
  env.featureProjectSpace = false;
  expect((await redeem(token, next.ticket)).status).toBe(412);
});

it("releases a cancelled web stream and requires a fresh ticket", async () => {
  const { issue, token } = await fixture();
  const { ticket } = await issue();
  const res = await redeem(token, ticket);
  expect(res.status).toBe(200);
  await res.body!.cancel();
  expect((await redeem(token, ticket)).status).toBe(403);
  expect(Buffer.from(await (await redeem(token, (await issue()).ticket)).arrayBuffer())).toEqual(sample);
});

it.each(["finish", "close", "error", "disconnected"])("settles exactly once for Node %s", async event => {
  const { issue, token } = await fixture();
  const outgoing = Object.assign(new EventEmitter(), { destroyed: event === "disconnected" });
  const response = await redeem(token, (await issue()).ticket, outgoing);
  const prepared = receipts().find(r => r.action === "project.mcp_download.prepared");
  expect(prepared).toBeDefined();
  if (event !== "disconnected") {
    expect(response.status).toBe(200);
    await response.arrayBuffer();
    expect((await redeem(token, (await issue()).ticket)).status).toBe(429);
    outgoing.emit(event);
  } else expect(response.ok).toBe(false);
  outgoing.emit("close");
  const ends = receipts().filter(r => /\.(server_finished|stream_closed|cancelled|failed)$/.test(r.action) &&
    (r.afterJson as { operationId: number }).operationId === (prepared!.afterJson as { operationId: number }).operationId);
  expect(ends.map(r => r.action)).toEqual(["project.mcp_download." +
    (event === "finish" ? "server_finished" : event === "error" ? "failed" : "cancelled")]);
  expect(Buffer.from(await (await redeem(token, (await issue()).ticket)).arrayBuffer())).toEqual(sample);
});
