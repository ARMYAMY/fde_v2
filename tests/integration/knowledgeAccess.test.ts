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
import { LLM_CONFIG } from "../../api/lib/llm";

// Only the external model boundary is replaced. Hono, tRPC, JWT and SQLite are real.
const model = vi.hoisted(() => ({
  chatText: vi.fn(),
  realChatText: undefined as typeof import("../../api/lib/llm")["chatText"] | undefined,
}));
const originalDatabasePath = vi.hoisted(() => {
  const original = process.env.DATABASE_PATH;
  if (!original?.endsWith("fixture.sqlite")) throw new Error("Expected guarded fixture database path");
  process.env.DATABASE_PATH = original.slice(0, -"fixture.sqlite".length) + "knowledge-access.sqlite";
  return original;
});
vi.mock("../../api/lib/llm", async importOriginal => {
  const original = await importOriginal<typeof import("../../api/lib/llm")>();
  model.realChatText = original.chatText;
  return { ...original, chatText: model.chatText };
});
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
    await expect(other.api.visitAnalysis.transcript.query({ customerId: customer.id })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect((await other.api.knowledgeBase.ask.mutate({ query: "publicmarker" })).sources.length).toBeGreaterThan(0);
    expect((await owner.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toContainEqual(expect.objectContaining({ sourceType: "transcript", sourceId: 9876 }));
    expect(await owner.api.visitAnalysis.transcript.query({ customerId: customer.id })).toMatchObject({ found: true, content: "rawmarker 私密原文" });
    db.insert(schema.groupRoleAssignments).values({ customerGroupId: group.id, userId: other.id, role: "technical", updatedBy: owner.id }).run();
    expect((await other.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toHaveLength(1);
    expect(await other.api.visitAnalysis.transcript.query({ customerId: customer.id })).toMatchObject({ found: true });
    db.delete(schema.groupRoleAssignments).where(eq(schema.groupRoleAssignments.userId, other.id)).run();
    expect((await other.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toEqual([]);
    await expect(other.api.visitAnalysis.transcript.query({ customerId: customer.id })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const admin = await actor("admin");
    expect((await admin.api.knowledgeBase.ask.mutate({ query: "rawmarker" })).sources).toHaveLength(1);
    expect(await admin.api.visitAnalysis.transcript.query({ customerId: customer.id })).toMatchObject({ found: true });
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
  it("fails closed after a source is deleted and for an unknown indexed source type", async () => {
    const reader = await actor();
    const { customer } = visit(reader.id, "deleted-source");
    const transcript = db.insert(schema.transcripts).values({ customerId: customer.id, content: "orphanmarker" }).returning().get();
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "orphanmarker" })).sources).toHaveLength(1);
    db.delete(schema.transcripts).where(eq(schema.transcripts.id, transcript.id)).run();
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "orphanmarker" })).sources).toEqual([]);
    rebuildKnowledgeIndex();
    // Simulate a stale index after deletion without weakening foreign-key enforcement.
    const stale = db.insert(schema.knowledgeChunks).values({ sourceKey: `transcript:${transcript.id}`, sourceType: "transcript", sourceId: transcript.id, customerId: customer.id, customerGroupId: customer.customerGroupId, title: "orphanmarker", content: "orphanmarker", contentHash: "fixture-stale" }).returning().get();
    sqlite.prepare("INSERT INTO knowledge_chunks_fts(rowid,title,content) VALUES(?,?,?)").run(stale.id, stale.title, stale.content);
    expect((await reader.api.knowledgeBase.ask.mutate({ query: "orphanmarker" })).sources).toEqual([]);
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
  it("aborts real model transport on timeout and releases both admission slots", async () => {
    const a = await actor(), b = await actor(), c = await actor();
    visit(a.id, "timeout");
    const signals: AbortSignal[] = [], rejectPending: Array<() => void> = [];
    const mockFlag = vi.spyOn(LLM_CONFIG, "mock", "get").mockReturnValue(false);
    const apiKey = vi.spyOn(LLM_CONFIG, "apiKey", "get").mockReturnValue("fixture-key");
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) throw Error("Real transport must pass an AbortSignal");
      signals.push(signal);
      const cancel = () => reject(new DOMException("Fixture aborted", "AbortError"));
      signal.addEventListener("abort", cancel, { once: true });
      rejectPending.push(cancel);
    }));
    model.chatText.mockImplementation(model.realChatText!);
    const requests: Array<Promise<unknown>> = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      requests.push(a.api.knowledgeBase.ask.mutate({ query: "publicmarker" }));
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      requests.push(b.api.knowledgeBase.ask.mutate({ query: "publicmarker" }));
      await vi.waitFor(() => expect(signals).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(180_001);
      expect(await Promise.all(requests)).toEqual([
        expect.objectContaining({ degraded: true }), expect.objectContaining({ degraded: true }),
      ]);
      expect(signals.every(signal => signal.aborted)).toBe(true);
      transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "模型恢复" } }] }));
      const recovered = c.api.knowledgeBase.ask.mutate({ query: "publicmarker" });
      requests.push(recovered);
      await vi.advanceTimersByTimeAsync(0);
      expect(await recovered).toMatchObject({ degraded: false, answer: "模型恢复" });
    } finally {
      rejectPending.forEach(cancel => cancel());
      await vi.runOnlyPendingTimersAsync();
      await Promise.allSettled(requests);
      vi.useRealTimers();
      transport.mockRestore(); mockFlag.mockRestore(); apiKey.mockRestore();
    }
  });
  it.each([10, 100, 500])("records safe retrieval timing for %i isolated sample rows", async sampleRows => {
    const reader = await actor();
    for (let n = 0; n < sampleRows; n++) visit(reader.id, `timing-${n}`);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    let timing: unknown;
    try {
      const result = await reader.api.knowledgeBase.ask.mutate({ query: "publicmarker" });
      expect(result.sources.length).toBeGreaterThan(0);
      const records = log.mock.calls.filter(call => call[0] === "[knowledge.retrieval]");
      expect(records).toHaveLength(1);
      timing = records[0][1];
      expect(timing).toEqual({ routeType: "rag", outcome: "ok", durationMs: expect.any(Number) });
      const durationMs = (timing as { durationMs: number }).durationMs;
      expect(Number.isFinite(durationMs) && durationMs >= 0).toBe(true);
      expect(JSON.stringify(records)).not.toContain("publicmarker");
      expect(JSON.stringify(records)).not.toContain(`knowledge-${reader.id}`);
    } finally { log.mockRestore(); }
    // Observation only: CI hardware and index rebuild cost are not performance gates.
    console.info("[knowledge.fixture-timing]", { sampleRows, timing });
  });
});
