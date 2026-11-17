/** openJiuwen 调用审计落库测试：建表幂等 + 成功/降级各写一条（内存 SQLite）。 */
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));`);
  return { ...actual, getSqliteClient: () => sqlite };
});

import { __setCachedToken, auditOpenJiuwenFallback, callOpenJiuwenAgent, OpenJiuwenError, type OpenJiuwenConfig } from "./openjiuwen";
import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenCalls } from "../../db/openjiuwen-call-schema";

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
});

describe("audit 落库", () => {
  it("成功调用写一条 status=success（含 requestId/latency/规模）", async () => {
    ensure();
    const sseBody = 'data: {"event": "plugin_start", "plugin": {"name": "simulate_quote_margin", "arguments": "{}", "tool_call_id": "tc"}}\ndata: {"event": "summary_response", "content": "可以报。"}';
    const fetchImpl = vi.fn().mockResolvedValue(new Response(sseBody, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    const reply = await callOpenJiuwenAgent(config, "q", { token: "tok", fetchImpl: fetchImpl as unknown as typeof fetch });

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
    expect(row.latency_ms).toBe(420);
    expect(row.tool_count).toBe(0);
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
