import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { rebuildKnowledgeIndex } from "../../api/services/knowledgeIndex";

// Only the external model boundary is replaced. Hono, tRPC, JWT and SQLite are real.
const model = vi.hoisted(() => ({ chatText: vi.fn() }));
const originalDatabasePath = vi.hoisted(() => {
  const original = process.env.DATABASE_PATH;
  if (!original?.endsWith("fixture.sqlite")) throw new Error("Expected guarded fixture database path");
  process.env.DATABASE_PATH = original.slice(0, -"fixture.sqlite".length) + "knowledge-access.sqlite";
  return original;
});
vi.mock("../../api/lib/llm", async importOriginal => ({
  ...await importOriginal<typeof import("../../api/lib/llm")>(), chatText: model.chatText,
}));
const app = createApp(), db = getDb(), sqlite = getSqliteClient();
let userSequence = 100;
function api(token?: string) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => app.fetch(new Request(String(input), init)),
  })] });
}
async function actor(role = "user") {
  const id = ++userSequence;
  db.insert(schema.users).values({ id, username: `knowledge-${id}`, passwordHash: "fixture-unused", status: "approved", role }).run();
  return { id, api: api(await issueAccessToken(id, 0)) };
}
function visit(creatorId: number, suffix: string) {
  const group = db.insert(schema.customerGroups).values({ name: `客户-${suffix}`, normalizedName: suffix }).returning().get();
  const customer = db.insert(schema.customers).values({ slug: suffix, name: group.name, customerGroupId: group.id, userId: creatorId, data: {}, summary: "publicmarker 公开资料" }).returning().get();
  return { group, customer };
}
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length) throw Error("Refusing populated database");
  const empty = await generateSQLiteDrizzleJson({}), current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
  sqlite.exec("CREATE VIRTUAL TABLE knowledge_chunks_fts USING fts5(title, content, tokenize='trigram'); CREATE TABLE knowledge_index_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER);");
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT knowledge_http"); model.chatText.mockReset().mockResolvedValue("仅基于获准证据"); });
afterEach(() => { sqlite.exec("ROLLBACK TO knowledge_http; RELEASE knowledge_http"); });
afterAll(() => { sqlite.close(); process.env.DATABASE_PATH = originalDatabasePath; });

describe("knowledge HTTP authorization and admission", () => {
  it("rejects anonymous requests and keeps public profiles while protecting raw transcripts", async () => {
    const owner = await actor(), other = await actor();
    const { customer, group } = visit(owner.id, "raw");
    db.insert(schema.transcripts).values({ id: 9876, customerId: customer.id, content: "rawmarker 私密原文" }).run();
    await expect(api().knowledgeBase.ask.mutate({ query: "rawmarker" })).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    const denied = await other.api.knowledgeBase.ask.mutate({ query: "rawmarker" });
    expect(denied.sources).toEqual([]);
    expect(model.chatText).not.toHaveBeenCalled();
    expect((await other.api.knowledgeBase.ask.mutate({ query: "publicmarker" })).sources.length).toBeGreaterThan(0);
    expect((await owner.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toContainEqual(expect.objectContaining({ sourceType: "transcript", sourceId: 9876 }));
    db.insert(schema.groupRoleAssignments).values({ customerGroupId: group.id, userId: other.id, role: "technical", updatedBy: owner.id }).run();
    expect((await other.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toHaveLength(1);
    db.delete(schema.groupRoleAssignments).where(eq(schema.groupRoleAssignments.userId, other.id)).run();
    expect((await other.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toEqual([]);
    expect((await (await actor("admin")).api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toHaveLength(1);
  });
  it("applies access before both retrieval limits and sends only authorized model context", async () => {
    const owner = await actor(), reader = await actor();
    for (let n = 0; n < 25; n++) {
      const { customer } = visit(owner.id, `hidden-${n}`);
      db.insert(schema.transcripts).values({ customerId: customer.id, content: "limitmarker 短词 secretpayload ".repeat(20) }).run();
    }
    const { customer } = visit(reader.id, "visible");
    db.insert(schema.transcripts).values({ customerId: customer.id, content: "limitmarker 短词 visiblepayload" }).run();
    const result = await reader.api.knowledgeBase.ask.mutate({ query: "limitmarker" });
    expect(result.sources).toHaveLength(1);
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "短词" })).sources).toHaveLength(1);
    expect(JSON.stringify(model.chatText.mock.calls)).not.toContain("secretpayload");
    model.chatText.mockRejectedValueOnce(new Error("fixture provider failure"));
    const fallback = await reader.api.knowledgeBase.ask.mutate({ query: "limitmarker" });
    expect(fallback.degraded).toBe(true);
    expect(fallback.answer).toContain("visiblepayload");
    expect(JSON.stringify(fallback)).not.toContain("secretpayload");
  });
  it("uses current linked-project access in RAG, stage and stalled queries", async () => {
    const owner = await actor(), reader = await actor();
    const { customer, group } = visit(owner.id, "linked-private");
    const project = db.insert(schema.projects).values({ code: "LINKED", name: "机密项目", customerGroupId: group.id, ownerUserId: owner.id, accessLevel: "confidential" }).returning().get();
    db.insert(schema.projectSourceLinks).values({ projectId: project.id, customerGroupId: group.id, sourceType: "visit", sourceId: customer.id, createdBy: owner.id }).run();
    db.update(schema.customers).set({ visitAt: new Date("2000-01-01") }).where(eq(schema.customers.id, customer.id)).run();
    for (const query of ["publicmarker", "阶段客户", "超过30天未拜访"]) {
      expect((await reader.api.knowledgeBase.ask.mutate({ query })).sources).toEqual([]);
    }
    const membership = db.insert(schema.projectMembers).values({ projectId: project.id, userId: reader.id, role: "member", canViewConfidential: 1, createdBy: owner.id }).returning().get();
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "publicmarker" })).sources).toHaveLength(1);
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.id, membership.id)).run();
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "publicmarker" })).sources).toEqual([]);
  });
  it("filters restricted structured tasks before LIMIT and overview counts", async () => {
    const owner = await actor(), reader = await actor();
    const { customer, group } = visit(owner.id, "structured");
    const project = db.insert(schema.projects).values({ code: "PRIVATE", name: "受限项目", customerGroupId: group.id, ownerUserId: owner.id, accessLevel: "restricted" }).returning().get();
    for (let n = 0; n < 105; n++) db.insert(schema.actionItems).values({ customerGroupId: group.id, sourceVisitId: customer.id, projectId: project.id, fingerprint: `hidden-${n}`, content: "hidden-task-payload", owner: "us", dueDate: "2000-01-01", status: "open" }).run();
    db.insert(schema.actionItems).values({ customerGroupId: group.id, sourceVisitId: customer.id, fingerprint: "visible", content: "visible-task-payload", owner: "us", dueDate: "2001-01-01", status: "open" }).run();
    const result = await reader.api.knowledgeBase.ask.mutate({ query: "逾期任务" });
    expect(result.sources).toHaveLength(1);
    expect(result.structuredSummary).toContain("1 项");
    expect(JSON.stringify(model.chatText.mock.calls)).not.toContain("hidden-task-payload");
    const overview = await reader.api.knowledgeBase.ask.mutate({ query: "业务总览" });
    expect(overview.sources[0].excerpt).toContain("进行中任务 1 项");
    const hybrid = await reader.api.knowledgeBase.ask.mutate({ query: "逾期任务原因" });
    expect(hybrid.routeType).toBe("hybrid");
    expect(JSON.stringify(hybrid)).not.toContain("hidden-task-payload");
  });
  it("fails closed for an orphan transcript and an unknown indexed source type", async () => {
    const reader = await actor();
    db.insert(schema.transcripts).values({ customerId: 999999, content: "orphanmarker" }).run();
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "orphanmarker" })).sources).toEqual([]);
    rebuildKnowledgeIndex();
    const row = db.insert(schema.knowledgeChunks).values({ sourceKey: "unknown:1", sourceType: "unknown", sourceId: 1, title: "unknownmarker", content: "unknownmarker", contentHash: "fixture" }).returning().get();
    sqlite.prepare("INSERT INTO knowledge_chunks_fts(rowid,title,content) VALUES(?,?,?)").run(row.id, row.title, row.content);
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "unknownmarker" })).sources).toEqual([]);
  });
  it("preserves public legacy profiles without a customer group", async () => {
    const reader = await actor();
    db.insert(schema.customers).values({ slug: "ungrouped", name: "公开旧资料", data: {}, summary: "ungroupedmarker" }).run();
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "ungroupedmarker" })).sources).toContainEqual(expect.objectContaining({ customerGroupId: null, sourceType: "customer_profile" }));
  });
  it("limits a user to ten requests per minute", async () => {
    const reader = await actor();
    for (let n = 0; n < 10; n++) await reader.api.knowledgeBase.ask.mutate({ query: "notfoundmarker" });
    await expect(reader.api.knowledgeBase.ask.mutate({ query: "notfoundmarker" })).rejects.toMatchObject({ data: { code: "TOO_MANY_REQUESTS" } });
  });
  it("caps in-flight requests at two and releases slots after model failure", async () => {
    const a = await actor(), b = await actor(), c = await actor();
    visit(a.id, "concurrency");
    const pending: Array<(value: string) => void> = [];
    model.chatText.mockImplementation(() => new Promise<string>(resolve => pending.push(resolve)));
    const first = a.api.knowledgeBase.ask.mutate({ query: "publicmarker" });
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const second = b.api.knowledgeBase.ask.mutate({ query: "publicmarker" });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    try {
      await expect(c.api.knowledgeBase.ask.mutate({ query: "publicmarker" })).rejects.toMatchObject({ data: { code: "TOO_MANY_REQUESTS" } });
    } finally { pending.forEach(resolve => resolve("done")); await Promise.all([first, second]); }
    model.chatText.mockRejectedValue(new Error("fixture model failure"));
    for (let n = 0; n < 3; n++) expect((await c.api.knowledgeBase.ask.mutate({ query: "publicmarker" })).degraded).toBe(true);
  });
});
