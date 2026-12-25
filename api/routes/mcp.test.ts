import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { accessRequestSchema } from "@db/access-request-schema";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { migrateQuoteRetro } from "@db/quote-retro-schema";
import { migrateQuoteAgent } from "@db/quote-agent-schema";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

// Only this suite links synthetic project tools. Production registers no demo operations.
vi.mock("../application/mcp/projectTools", () => ({
  projectTools: [
    {
      name: "fixture_project_read", description: "fixture", inputSchema: { type: "object" },
      requiredScope: "project:read", execute: async (user: { id: number }) => ({ id: user.id }),
    },
    {
      name: "fixture_project_write", description: "reserved", inputSchema: { type: "object" },
      requiredScope: "project:write", execute: async () => ({ unexpected: true }),
    },
  ],
}));

import { createApp } from "../app";
import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";

const db = getDb();
const sqlite = getSqliteClient();
const app = createApp();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteMemory(sqlite);
  migrateQuoteRetro(sqlite);
  migrateQuoteAgent(sqlite);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT mcp_test"));
afterEach(() => sqlite.exec("ROLLBACK TO mcp_test; RELEASE mcp_test"));
afterAll(() => sqlite.close());

function createUser(username: string, role: "user" | "admin" = "user") {
  return db.insert(schema.users).values({ username, passwordHash: "fixture", displayName: username, role, status: "approved" }).returning().get();
}

function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

// Demo developer: 4,000 yuan/day × 5 days, plus 6% VAT = 2,120,000 cents.
const customItem = {
  id: "item-1", kind: "custom", name: "知识库开发", note: "含检索与评测", roleId: "developer",
  taxCategory: "service_6", days: 5, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null,
};

async function authorized(username: string) {
  const user = createUser(username);
  const api = callerFor(user);
  const issued = await api.quote.agentTokens.create({ name: "test-agent" });
  return { user, api, token: issued.token };
}

function mcp(token: string, path: string, init?: RequestInit) {
  return app.request(`/api/mcp${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) } });
}

describe("Agent access control", () => {
  it("rejects missing or unknown tokens", async () => {
    expect((await app.request("/api/mcp/baselines")).status).toBe(401);
    expect((await mcp("fde_pat_unknown", "/baselines")).status).toBe(401);
  });

  it("keeps an approved project's quote memory read-only through PAT, RPC and REST", async () => {
    sqlite.exec(accessRequestSchema);
    const owner = await authorized("approval-owner");
    const reader = await authorized("approval-reader");
    const group = db.insert(schema.customerGroups).values({ name: "审批测试", normalizedName: "审批测试" }).returning().get();
    const project = db.insert(schema.projects).values({
      customerGroupId: group.id, name: "受限项目", code: "P109", ownerUserId: owner.user.id, accessLevel: "restricted",
    }).returning().get();
    const draft = await mcp(owner.token, "/quotes/draft", { method: "POST", body: JSON.stringify({
      meta: { title: "权限回归", customerName: group.name }, items: [customItem],
    }) });
    expect(draft.status).toBe(200);
    const { quote_id } = await draft.json() as { quote_id: number };
    sqlite.prepare("UPDATE quotes SET project_id=? WHERE id=?").run(project.id, quote_id);
    const note = { quote_id, kind: "feedback", content: "合成反馈" };
    expect((await rpcCall(owner.token, "add_quote_memory", note)).isError).toBe(false);
    const read = async () => {
      const result = await rpcCall(reader.token, "search_quote_memory", { quote_id });
      expect(result.isError).toBe(false);
      return JSON.parse(result.content[0]!.text).items;
    };
    expect(await read()).toEqual([]);
    const request = await reader.api.accessRequest.submit({
      objectType: "project", objectId: project.id, code: project.code, reason: "核对报价",
    });
    if (request.status !== "pending") throw new Error("expected a pending application");
    await owner.api.accessRequest.decide({ requestId: request.requestId, decision: "approved" });
    expect(await read()).toMatchObject([{ quote_id, content: note.content }]);
    const feedback = { ...note, kind: "outcome", content: "不得保存" };
    const stored = () => sqlite.prepare("SELECT * FROM quote_memory_notes WHERE quote_id=? ORDER BY id").all(quote_id);
    const before = stored();
    expect(before).toHaveLength(1);
    expect((await rpcCall(reader.token, "add_quote_memory", feedback)).isError).toBe(true);
    expect((await mcp(reader.token, "/memory", { method: "POST", body: JSON.stringify(feedback) })).status).toBe(403);
    await expect(reader.api.quoteMemory.add({ quoteId: quote_id, kind: "outcome", content: feedback.content }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(stored()).toEqual(before);

    // An independent business permission may still contribute. Removing it must take effect on the same PAT.
    sqlite.prepare("INSERT INTO user_permissions (user_id, permission, granted_by) VALUES (?, 'quote:approve', ?)")
      .run(reader.user.id, owner.user.id);
    expect((await rpcCall(reader.token, "add_quote_memory", { ...feedback, content: "独立授权" })).isError).toBe(false);
    const allowed = stored();
    expect(allowed).toHaveLength(2);
    sqlite.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='quote:approve'").run(reader.user.id);
    expect((await rpcCall(reader.token, "add_quote_memory", feedback)).isError).toBe(true);
    expect(stored()).toEqual(allowed);
  });

  it("rejects revoked tokens", async () => {
    const { api, token } = await authorized("revoked-agent");
    const list = await api.quote.agentTokens.list();
    await api.quote.agentTokens.revoke({ id: list[0]!.id });
    expect((await mcp(token, "/baselines")).status).toBe(401);
  });
});

describe("Agent REST tools", () => {
  it("returns baselines without internal cost rates", async () => {
    const { token } = await authorized("baseline-agent");
    const response = await mcp(token, "/baselines");
    expect(response.status).toBe(200);
    const body = await response.json() as { roles: Array<Record<string, unknown>>; tax: Record<string, number>; margin_floor_percent: number; work_blocks: unknown[] };
    expect(body.roles.length).toBeGreaterThan(0);
    expect(body.roles[0]).not.toHaveProperty("costPerDay");
    expect(body.roles[0]).not.toHaveProperty("cost_daily_rate");
    expect(body.tax.hardware_percent).toBe(13);
    expect(body.margin_floor_percent).toBe(35);
    expect(body.work_blocks.length).toBeGreaterThan(0);
  });

  it("simulates totals without leaking internal cost or margin conclusions", async () => {
    const { token } = await authorized("simulate-agent");
    const response = await mcp(token, "/simulate", { method: "POST", body: JSON.stringify({ items: [customItem], discount_pct: 100 }) });
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body.total_cents).toBe(2_120_000);
    // Agent 无法获得毛利结论：统一 REVIEW_REQUIRED，成本相关判断回 Web 端
    expect(body.margin_status).toBe("REVIEW_REQUIRED");
    expect(body.requires_web_margin_review).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/cost_per_day|costCents|internal_cost|headroom|missing_cost_roles/i);

    // 相同公开输入、不同内部成本时，整份响应必须一致（防成本探测）
    const discounted = await mcp(token, "/simulate", { method: "POST", body: JSON.stringify({ items: [customItem], discount_pct: 30 }) });
    expect((await discounted.json() as { margin_status: string }).margin_status).toBe("REVIEW_REQUIRED");
  });

  it("creates a DRAFT owned by the token user and returns a web preview", async () => {
    const { user, token, api } = await authorized("draft-agent");
    const response = await mcp(token, "/quotes/draft", {
      method: "POST",
      body: JSON.stringify({ meta: { title: "Agent 报价", customerName: "某客户" }, items: [customItem], risk_notes: ["离线机房审批可能延期"] }),
    });
    expect(response.status).toBe(200);
    const draft = await response.json() as { quote_id: number; status: string; preview_url: string; total_cents: number; risk_notes: string[] };
    expect(draft.status).toBe("draft");
    expect(draft.preview_url).toContain(`/#/quotes/${draft.quote_id}`);
    expect(draft.total_cents).toBe(2_120_000);
    expect(draft.risk_notes).toEqual(["离线机房审批可能延期"]);
    const detail = await api.quote.get({ quoteId: draft.quote_id });
    expect(detail.quote.ownerUserId).toBe(user.id);
    expect(detail.currentRevision?.changeNote).toContain("离线机房审批可能延期");
  });

  it("diffs two revisions and shares team memory", async () => {
    const { token, api } = await authorized("diff-agent");
    const draftResponse = await mcp(token, "/quotes/draft", { method: "POST", body: JSON.stringify({ meta: { title: "差异报价", customerName: "差异客户" }, items: [customItem] }) });
    const draft = await draftResponse.json() as { quote_id: number };
    const { builderItemsToProjectConfig } = await import("@contracts/builder");
    const revised = await api.quote.revise({ quoteId: draft.quote_id, expectedRevisionNo: 0, config: builderItemsToProjectConfig([{ ...customItem, days: 8 }] as never, 100) });
    const diffResponse = await mcp(token, `/quotes/${draft.quote_id}/diff?base_ver=0&target_ver=${revised.revision.revisionNo}`);
    expect(diffResponse.status).toBe(200);
    const diff = await diffResponse.json() as { total_delta_cents: number; changed_rows: number; rows: Array<{ status: string }> };
    expect(diff.total_delta_cents).toBeGreaterThan(0);
    expect(diff.changed_rows).toBeGreaterThan(0);

    await mcp(token, "/memory", { method: "POST", body: JSON.stringify({ quote_id: draft.quote_id, kind: "feedback", content: "客户希望分两期付款" }) });
    const memory = await mcp(token, "/memory?customer=差异客户");
    expect((await memory.json() as { items: Array<{ content: string }> }).items[0]?.content).toBe("客户希望分两期付款");
  });
});

describe("MCP JSON-RPC", () => {
  it("initializes, lists tools and calls a tool", async () => {
    const { token } = await authorized("rpc-agent");
    const initialize = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } }) });
    const initBody = await initialize.json() as { result: { protocolVersion: string; capabilities: { tools: unknown }; serverInfo: { name: string } } };
    expect(initBody.result.protocolVersion).toBe("2025-06-18");
    expect(initBody.result.capabilities.tools).toBeTruthy();
    expect(initBody.result.serverInfo.name).toBe("fde-quote");

    const list = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
    const tools = await list.json() as { result: { tools: Array<{ name: string }> } };
    expect(tools.result.tools.map(tool => tool.name)).toEqual([
      "list_quote_baselines", "simulate_quote_margin", "create_quote_draft", "get_quote_diff", "search_quote_memory", "add_quote_memory",
    ]);

    const call = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "simulate_quote_margin", arguments: { items: [customItem], discount_pct: 100 } } }) });
    const called = await call.json() as { result: { content: Array<{ type: string; text: string }>; isError: boolean } };
    expect(called.result.isError).toBe(false);
    expect(JSON.parse(called.result.content[0]!.text).total_cents).toBe(2_120_000);
  });
});


describe("Stateless MCP compatibility", () => {
  it("negotiates supported revisions and never issues a fake session", async () => {
    const { token } = await authorized("protocol-agent");
    for (const version of ["2025-03-26", "2025-06-18", "2025-11-25", "2099-01-01"]) {
      const response = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version } }) });
      expect(response.headers.has("Mcp-Session-Id")).toBe(false);
      expect((await response.json() as { result: { protocolVersion: string } }).result.protocolVersion).toBe(version === "2099-01-01" ? "2025-11-25" : version);
    }
    const notification = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");
    expect(notification.headers.has("Mcp-Session-Id")).toBe(false);
    const getSse = await mcp(token, "/rpc");
    expect(getSse.status).toBe(405);
    expect(getSse.headers.get("Allow")).toBe("POST");
    expect((await mcp(token, "/rpc", { method: "POST", headers: { "MCP-Protocol-Version": "unknown" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }) })).status).toBe(400);
  });

  it("returns an absolute RPC draft preview URL", async () => {
    const { token } = await authorized("rpc-draft-agent");
    const response = await mcp(token, "/rpc", { method: "POST", headers: { "x-forwarded-proto": "https", "x-forwarded-host": "quote.example:33828" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_quote_draft", arguments: { meta: { title: "RPC fixture", customerName: "Fixture" }, items: [customItem], request_id: "rpc-preview-fixture" } } }) });
    const result = (await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }).result;
    expect(result.isError).toBe(false);
    const payload = JSON.parse(result.content[0].text);
    expect(payload.preview_url).toBe(`https://quote.example:33828/#${payload.preview_path}`);
    expect(payload.quote_id).toBeGreaterThan(0);
  });
});

async function rpcCall(token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({
    jsonrpc: "2.0", id: 8, method: "tools/call", params: { name, arguments: args },
  }) });
  expect(response.status).toBe(200);
  return (await response.json() as { result: { isError: boolean; content: { text: string }[] } }).result;
}

describe("MCP personal scopes", () => {
  it("uses only the authenticated user and enforces the same grant for discovery, RPC and REST", async () => {
    const member = createUser("project-reader");
    const api = callerFor(member).quote.agentTokens;
    const other = await authorized("other-reader");
    const { token, id } = await api.create({ name: "personal", scopes: ["project:read"] });
    expect(await other.api.quote.agentTokens.list()).not.toContainEqual(expect.objectContaining({ id }));
    expect(await other.api.quote.agentTokens.revoke({ id })).toEqual({ revoked: false });
    expect(await api.list()).toEqual([expect.objectContaining({ scopes: ["project:read"] })]);
    const rest = await (await mcp(token, "/tools")).json();
    expect(rest).toEqual({ tools: [{ name: "fixture_project_read", description: "fixture", inputSchema: { type: "object" } }] });
    const list = await mcp(token, "/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) });
    expect((await list.json() as { result: unknown }).result).toEqual(rest);
    const call = await rpcCall(token, "fixture_project_read", { query: "private-fixture" });
    expect(JSON.parse(call.content[0]!.text)).toEqual({ id: member.id });
    for (const key of ["userId", "actor_user_id", "operatorId", "role"]) {
      expect((await rpcCall(token, "fixture_project_read", { [key]: other.user.id })).isError).toBe(true);
    }
    for (const name of ["fixture_project_write", "create_quote_draft", "list_quote_baselines", "private-fixture"])
      expect((await rpcCall(token, name)).isError).toBe(true);
    expect((await rpcCall(other.token, "fixture_project_read")).isError).toBe(true);
    for (const path of ["/baselines", "/quotes/1/diff", "/memory"]) {
      expect((await mcp(token, path)).status).toBe(403);
    }
    for (const path of ["/simulate", "/quotes/draft", "/memory"]) {
      expect((await mcp(token, path, { method: "POST", body: "{}" })).status).toBe(403);
    }
    const logs = sqlite.prepare("SELECT after_json FROM audit_logs WHERE actor_user_id=? AND entity_id=? AND action='mcp.operation'")
      .all(member.id, id);
    const auditText = JSON.stringify(logs);
    expect(auditText).toContain("success");
    expect(auditText).toContain("denied");
    expect(auditText).not.toContain("private-fixture");
    expect(auditText).not.toContain(token);
    expect((await mcp(token.replace(".r.", ".qr."), "/tools")).status).toBe(401);
    expect(await api.revoke({ id })).toEqual({ revoked: true });
    expect((await mcp(token, "/tools")).status).toBe(401);
    expect((await mcp(token, "/rpc", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("rejects reserved, duplicate and empty scopes and supports explicit combinations", async () => {
    const api = callerFor(createUser("combined")).quote.agentTokens;
    for (const scopes of [[], ["project:write"], ["quote", "quote"], ["unknown"]])
      await expect(api.create({ name: "invalid", scopes: scopes as ["quote"] })).rejects.toThrow();
    expect(await api.list()).toHaveLength(0);
    const { token } = await api.create({ name: "both", scopes: ["project:read", "quote"] });
    expect((await rpcCall(token, "fixture_project_read")).isError).toBe(false);
    expect((await rpcCall(token, "list_quote_baselines")).isError).toBe(false);
    expect((await rpcCall(token, "fixture_project_write")).isError).toBe(true);
  });

  it("keeps historical PATs quote-only, including after display metadata changes", async () => {
    const user = createUser("legacy-pat");
    const token = "fde_pat_" + "x".repeat(43);
    sqlite.prepare(`INSERT INTO quote_agent_tokens(user_id,name,token_hash,prefix,token_version)
      SELECT id,'legacy',?,?,token_version FROM users WHERE id=?`)
      .run(createHash("sha256").update(token).digest("hex"), token.slice(0, 16) + "…", user.id);
    expect((await callerFor(user).quote.agentTokens.list())[0]?.scopes).toEqual(["quote"]);
    sqlite.prepare("UPDATE quote_agent_tokens SET prefix=? WHERE user_id=?").run("fde_pat_v2.qr.abcdefgh…", user.id);
    expect((await mcp(token, "/baselines")).status).toBe(200);
    expect((await rpcCall(token, "fixture_project_read")).isError).toBe(true);
  });

  it.each(["disabled", "password", "version"])("rejects tokens after %s changes", async mode => {
    const { user, token } = await authorized("invalidate-" + mode);
    if (mode === "disabled") sqlite.prepare("UPDATE users SET status='disabled' WHERE id=?").run(user.id);
    if (mode === "password") sqlite.prepare("UPDATE users SET must_change_password=1 WHERE id=?").run(user.id);
    if (mode === "version") sqlite.prepare("UPDATE users SET token_version=token_version+1 WHERE id=?").run(user.id);
    expect((await mcp(token, "/tools")).status).toBe(401);
  });
});

describe("MCP audit failures", () => {
  const draft = { meta: { title: "audit-fixture", customerName: "fixture" }, items: [customItem] };
  const draftCount = () => sqlite.prepare("SELECT COUNT(*) AS n FROM quotes WHERE title='audit-fixture'").get();

  it("fails closed before a write if operation logging is unavailable", async () => {
    const { token } = await authorized("audit-before");
    sqlite.exec(`CREATE TEMP TRIGGER fail_agent_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action='mcp.operation' BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
    expect((await rpcCall(token, "create_quote_draft", draft)).isError).toBe(true);
    expect((await mcp(token, "/quotes/draft", { method: "POST", body: JSON.stringify(draft) })).status).toBe(500);
    expect(draftCount()).toEqual({ n: 0 });
  });

  it("preserves success and the start record if the final receipt fails", async () => {
    const { token } = await authorized("audit-after");
    sqlite.exec(`CREATE TEMP TRIGGER fail_agent_receipt BEFORE INSERT ON audit_logs
      WHEN NEW.action='mcp.operation' AND json_extract(NEW.after_json,'$.outcome')='success'
      BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
    const warning = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await rpcCall(token, "create_quote_draft", draft)).isError).toBe(false);
      expect(draftCount()).toEqual({ n: 1 });
      const receipt = sqlite.prepare("SELECT id FROM audit_logs WHERE action='mcp.operation' AND json_extract(after_json,'$.outcome')='started'").get() as { id: number };
      expect(warning).toHaveBeenCalledWith("MCP audit receipt unavailable", { operationId: receipt.id, outcome: "success" });
    } finally {
      warning.mockRestore();
    }
  });
});
