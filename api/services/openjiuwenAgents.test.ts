/** Agent 目录缓存：平台名称/状态/渠道短码、10 分钟缓存、失败回退上次同步目录。 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));`);
  return { ...actual, getSqliteClient: () => sqlite };
});

vi.mock("./openjiuwenConfig", () => {
  class OpenJiuwenConfigError extends Error {
    status = 400;
  }
  return {
    OpenJiuwenConfigError,
    resolveOpenJiuwenConfig: () => ({
      authBase: "http://kc.example",
      realm: "jiuwen-test",
      clientId: "fde-integration",
      clientSecret: "secret-x",
      gateway: "http://gw.example",
      shortCode: "Xq2J3QLR",
      workspaceId: "ws-1",
    }),
    resolveContractShortCode: () => "Xq2J3QLR",
    bindOpenJiuwenChannel: vi.fn(),
  };
});

import { __setCachedToken } from "../integrations/openjiuwen";
import { getSqliteClient } from "../queries/connection";
import { MIGRATION_ID, migrateOpenJiuwenAgents } from "../../db/openjiuwen-agents-schema";
import { bindOpenJiuwenChannel } from "./openjiuwenConfig";
import { bindOpenJiuwenAgent, listOpenJiuwenAgents } from "./openjiuwenAgents";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function agentFetch() {
  return vi.fn(async (url: string) => {
    if (url.includes("/channels")) {
      return jsonResponse(200, {
        count: 1,
        channel_list: [{ short_code: "Xq2J3QLR", channel_type: "WEB_PAGE", status: "released" }],
      });
    }
    return jsonResponse(200, {
      count: 1,
      agent_list: [{
        agent_id: "agent-1",
        name: "FDE报价专家",
        description: "报价与毛利解释",
        status: "published",
        creator: "严文会",
        update_time: 1794971379000,
      }],
    });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  __setCachedToken(null);
  vi.restoreAllMocks();
});

describe("listOpenJiuwenAgents", () => {
  it("首次同步把平台名称/状态/渠道短码写入缓存并标记业务入口角色", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    const fetchImpl = agentFetch();
    const result = await listOpenJiuwenAgents({ refresh: true, fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.stale).toBe(false);
    expect(result.agents).toHaveLength(1);
    expect(result.agents[0]).toMatchObject({
      agentId: "agent-1",
      name: "FDE报价专家",
      status: "published",
      shortCode: "Xq2J3QLR",
      roles: ["default", "contract"],
    });
    expect(getSqliteClient().prepare("SELECT name, short_code FROM openjiuwen_agents").get()).toMatchObject({
      name: "FDE报价专家",
      short_code: "Xq2J3QLR",
    });
  });

  it("10 分钟内命中缓存，不再请求平台", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    const fetchImpl = agentFetch();
    await listOpenJiuwenAgents({ refresh: true, fetchImpl });
    const calls = (fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    const cached = await listOpenJiuwenAgents({ fetchImpl });
    expect(cached.ok).toBe(true);
    expect(cached.agents[0].name).toBe("FDE报价专家");
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls);
  });

  it("同步失败时回退上次成功目录并标记 stale", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    await listOpenJiuwenAgents({ refresh: true, fetchImpl: agentFetch() });
    const failing = vi.fn(async () => jsonResponse(500, { error_msg: "gateway down" })) as unknown as typeof fetch;
    const result = await listOpenJiuwenAgents({ refresh: true, fetchImpl: failing });
    expect(result.ok).toBe(false);
    expect(result.stale).toBe(true);
    expect(result.error).toContain("HTTP 500");
    expect(result.agents[0].name).toBe("FDE报价专家");
  });

  it("绑定只认已同步 Agent 的渠道短码；合同留空表示跟随默认", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    await listOpenJiuwenAgents({ refresh: true, fetchImpl: agentFetch() });
    const bindMock = vi.mocked(bindOpenJiuwenChannel);
    bindMock.mockClear();
    bindOpenJiuwenAgent({ role: "default", agentId: "agent-1", expectedVersion: 3 }, { id: 1, username: "admin" });
    expect(bindMock).toHaveBeenLastCalledWith(
      { role: "default", shortCode: "Xq2J3QLR", expectedVersion: 3 },
      { id: 1, username: "admin" },
    );
    bindOpenJiuwenAgent({ role: "contract", agentId: "", expectedVersion: 4 }, { id: 1, username: "admin" });
    expect(bindMock).toHaveBeenLastCalledWith(
      { role: "contract", shortCode: "", expectedVersion: 4 },
      { id: 1, username: "admin" },
    );
  });

  it("拒绝绑定未同步或不存在的 Agent", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    await listOpenJiuwenAgents({ refresh: true, fetchImpl: agentFetch() });
    expect(() => bindOpenJiuwenAgent({ role: "default", agentId: "missing", expectedVersion: 5 }, { id: 1, username: "admin" }))
      .toThrow(/已同步/);
  });
});

describe("migrateOpenJiuwenAgents", () => {
  it("建表幂等，迁移只记一次", () => {
    const db = getSqliteClient();
    migrateOpenJiuwenAgents(db);
    migrateOpenJiuwenAgents(db);
    const row = db.prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE id = ?").get(MIGRATION_ID) as { c: number };
    expect(row.c).toBe(1);
  });
});
