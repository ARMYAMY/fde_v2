/** openJiuwen 调用审计落库测试：建表幂等 + 成功/降级各写一条（内存 SQLite）。 */
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
process.env.OPENJIUWEN_AUDIT_TEST = "1";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));`);
  return { ...actual, getSqliteClient: () => sqlite };
});

import { __setCachedToken, auditOpenJiuwenEstimateResult, auditOpenJiuwenFallback, auditOpenJiuwenFallbackOutcome, callOpenJiuwenAgent, OpenJiuwenError, type OpenJiuwenConfig } from "./openjiuwen";
import { getSqliteClient } from "../queries/connection";
import { openjiuwenRouter } from "../routers/openjiuwen";
import { MIGRATION_ID_V3, migrateOpenJiuwenCalls } from "../../db/openjiuwen-call-schema";

const config: OpenJiuwenConfig = {
  authBase: "http://kc.example",
  realm: "jiuwen-test",
  clientId: "fde-integration",
  clientSecret: "secret-x",
  gateway: "http://gw.example",
  shortCode: "Xq2J3QLR",
  workspaceId: "ws-1",
};

afterEach(() => {
  // 清共享 token 缓存，避免污染同进程其他用例（openjiuwen.test.ts 依赖 fetchImpl 拦截 token 请求）
  __setCachedToken(null);
});

function ensure(): void {
  migrateOpenJiuwenCalls(getSqliteClient());
  // token 缓存注入：绕过 Keycloak，让 fetchImpl 只接到 chat 请求
  __setCachedToken({ token: "test-token", expiresAt: Date.now() + 60_000 });
}

function allRows(): Array<Record<string, unknown>> {
  return getSqliteClient().prepare("SELECT * FROM openjiuwen_agent_calls ORDER BY id").all() as Array<Record<string, unknown>>;
}

describe("migrateOpenJiuwenCalls", () => {
  it("建表幂等（跑两遍不报错、迁移只记一次）", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));`);
    migrateOpenJiuwenCalls(db);
    migrateOpenJiuwenCalls(db);
    const count = db.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE id = '20261117_openjiuwen_calls_v1'").get() as { c: number };
    expect(count.c).toBe(1);
    const cols = db.pragma("table_info(openjiuwen_agent_calls)") as Array<{ name: string }>;
    const names = cols.map(c => c.name);
    for (const expected of ["request_id", "channel", "short_code", "status", "fallback_kind", "tool_count", "text_length", "latency_ms", "created_at_ms", "quote_id", "contract_id"]) {
      expect(names).toContain(expected);
    }
    db.close();
  });
  it("clears legacy content without losing the audit event", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY)");
    migrateOpenJiuwenCalls(db);
    db.prepare("DELETE FROM schema_migrations WHERE id=?").run("20261118_openjiuwen_audit_metadata_v1");
    db.prepare(`INSERT INTO openjiuwen_agent_calls (request_id, short_code, status, fallback_kind, latency_ms, created_at_ms, query_brief, error_brief)
      VALUES ('legacy', 'agent', 'fallback', 'network', 20, 1, '报价内容', '上游原文')`).run();
    migrateOpenJiuwenCalls(db);
    migrateOpenJiuwenCalls(db);
    expect(db.prepare("SELECT request_id, query_brief, error_brief FROM openjiuwen_agent_calls").get()).toEqual({ request_id: "legacy", query_brief: null, error_brief: "network" });
    db.close();
  });
  it("preserves fast historical calls and explicitly tagged tests on upgrade", () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY)");
      migrateOpenJiuwenCalls(db);
      db.prepare("DELETE FROM schema_migrations WHERE id=?").run(MIGRATION_ID_V3);
      db.exec(`INSERT INTO openjiuwen_agent_calls (request_id, short_code, status, latency_ms, created_at_ms, source)
        VALUES ('business', 'agent', 'success', 20, 1, 'runtime'), ('test', 'agent', 'success', 20, 1, 'test')`);
      migrateOpenJiuwenCalls(db);
      expect(db.prepare("SELECT request_id, source FROM openjiuwen_agent_calls ORDER BY id").all()).toEqual([
        { request_id: "business", source: "runtime" }, { request_id: "test", source: "test" },
      ]);
    } finally { db.close(); }
  });
});

it("aggregates only measured latencies across channels and days, with admin access and source filtering", async () => {
  const db = getSqliteClient();
  migrateOpenJiuwenCalls(db);
  db.exec("SAVEPOINT latency_fixture");
  try {
    const insert = db.prepare(`INSERT INTO openjiuwen_agent_calls (request_id, channel, short_code, status, latency_ms, created_at_ms, source)
      VALUES (?, ?, 'agent', ?, ?, ?, ?)`);
    const now = Date.now();
    insert.run("a", "advice", "success", 100, now, "runtime");
    insert.run("b", "advice", "fallback", 0, now, "runtime");
    insert.run("c", "contract", "success", 301, now, "runtime");
    insert.run("d", "contract", "fallback", 0, now - 86_400_000, "runtime");
    insert.run("e", "contract", "success", 900, now, "test");
    const caller = (role: string) => openjiuwenRouter.createCaller({
      user: { id: 1, username: "fixture", role, displayName: null }, req: new Request("http://fixture.invalid"), resHeaders: new Headers(),
    });
    const stats = await caller("admin").callStats({ days: 7 });
    expect(stats.avgLatencyMs).toBe(201);
    expect(stats.days.map(({ total, fallback, avgLatencyMs }) => ({ total, fallback, avgLatencyMs }))).toEqual([
      { total: 3, fallback: 1, avgLatencyMs: 201 }, { total: 1, fallback: 1, avgLatencyMs: 0 },
    ]);
    expect(stats.overall).toEqual([
      { channel: "advice", total: 2, fallback: 1, avgLatencyMs: 100 },
      { channel: "contract", total: 2, fallback: 1, avgLatencyMs: 301 },
    ]);
    expect((await caller("admin").callStats({ days: 7, source: "test" })).avgLatencyMs).toBe(900);
    await expect(caller("user").callStats({ days: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  } finally { db.exec("ROLLBACK TO latency_fixture; RELEASE latency_fixture"); }
});

describe("audit 落库", () => {
  it("成功调用写一条 status=success（含 requestId/latency/规模）", async () => {
    ensure();
    const sseBody = 'data: {"event": "plugin_start", "plugin": {"name": "simulate_quote_margin", "arguments": "{}", "tool_call_id": "tc"}}\ndata: {"event": "summary_response", "content": "可以报。"}';
    const fetchImpl = vi.fn().mockResolvedValue(new Response(sseBody, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    const reply = await callOpenJiuwenAgent(config, "合同业务正文", { token: "tok", fetchImpl: fetchImpl as unknown as typeof fetch, context: { queryBrief: "客户敏感内容" } });

    const rows = allRows();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.status).toBe("success");
    expect(row.request_id).toBe(reply.requestId);
    expect(row.channel).toBe("advice_narrative");
    expect(row.short_code).toBe("Xq2J3QLR");
    expect(row.fallback_kind).toBeNull();
    expect(row.tool_count).toBe(1);
    expect(row.text_length).toBe("可以报。".length);
    expect(row.query_brief).toBeNull();
    expect(row.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it("降级路径写一条 status=fallback + fallbackKind", () => {
    ensure();
    const before = allRows().length;
    const error = new OpenJiuwenError("openJiuwen 网关请求失败: ECONNREFUSED", "network");
    error.requestId = "req-fallback-1";
    error.latencyMs = 420;
    auditOpenJiuwenFallback(error, "contract_review", { shortCode: "CT-AGENT" });

    const rows = allRows();
    expect(rows).toHaveLength(before + 1);
    const row = rows[rows.length - 1];
    expect(row.status).toBe("fallback");
    expect(row.request_id).toBe("req-fallback-1");
    expect(row.channel).toBe("contract_review");
    expect(row.fallback_kind).toBe("network");
    expect(row.error_brief).toBe("network:connect");
    expect(row.latency_ms).toBe(420);
    expect(row.tool_count).toBe(0);
    auditOpenJiuwenFallbackOutcome(error.requestId, "rules_ready");
    expect(allRows().filter(call => call.request_id === error.requestId)).toMatchObject([
      { status: "fallback", fallback_kind: "network", error_brief: "network:connect|rules_ready" },
    ]);
  });

  it("细分降级原因（连接/超时/工作流输出）写入 error_brief", () => {
    ensure();
    const cases: Array<[string, string, OpenJiuwenError["kind"], string]> = [
      ["req-timeout", "openJiuwen 请求超时(33000ms)", "network", "network:timeout"],
      ["req-connect", "openJiuwen 认证服务连接失败或超时", "network", "network:connect"],
      ["req-workflow", "工作流返回 INVALID_WORKFLOW_OUTPUT", "protocol", "protocol:workflow_output"],
    ];
    for (const [requestId, message, kind, brief] of cases) {
      const error = new OpenJiuwenError(message, kind);
      error.requestId = requestId;
      auditOpenJiuwenFallback(error, "quoteEstimate", { shortCode: "Xq2J3QLR" });
      const row = allRows().find(call => call.request_id === requestId);
      expect(row?.error_brief).toBe(brief);
    }
  });

  it("callOpenJiuwenAgent 失败时错误携带 requestId/latency（供降级审计）", async () => {
    ensure();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "auth" }), { status: 401 }));
    try {
      await callOpenJiuwenAgent(config, "q", { token: "bad", fetchImpl: fetchImpl as unknown as typeof fetch });
      expect.unreachable("应当抛出");
    } catch (error) {
      expect(error).toBeInstanceOf(OpenJiuwenError);
      const tagged = error as OpenJiuwenError;
      expect(tagged.requestId).toBeTruthy();
      expect(tagged.latencyMs).toBeGreaterThanOrEqual(0);
      expect(tagged.kind).toBe("auth");
      // 用错误自带的上下文直接写降级审计
      auditOpenJiuwenFallback(tagged, "advice_narrative", { shortCode: "Xq2J3QLR" });
      const rows = allRows().filter(r => r.status === "fallback");
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(rows[rows.length - 1].fallback_kind).toBe("auth");
      expect(rows[rows.length - 1].request_id).toBe(tagged.requestId);
    }
  });
});

it("报价工作流只在业务校验后落一条审计，记录待补信息而不记录正文", async () => {
  ensure();
  const finished = { event: "workflow_finished", data: { status: { code: 0 }, outputs: { responseContent: "模拟待补信息" } } };
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(`data: ${JSON.stringify(finished)}\n\n`));
  const reply = await callOpenJiuwenAgent(config, "模拟业务正文", { token: "tok", fetchImpl, targetKind: "workflow", deferAudit: true });
  expect(allRows().filter(row => row.request_id === reply.requestId)).toHaveLength(0);
  auditOpenJiuwenEstimateResult(reply, { shortCode: config.shortCode, userId: 17 }, "needs_clarification");
  expect(allRows().filter(row => row.request_id === reply.requestId)).toMatchObject([
    { status: "success", channel: "quoteEstimate", user_id: 17, error_brief: "needs_clarification", query_brief: null },
  ]);
});
