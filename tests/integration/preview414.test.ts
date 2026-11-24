// 414 根治回归测试：quote.preview 为 POST mutation；超大 payload 走请求体可正常预览；
// 未鉴权访问被拒绝；预览结果与 GET 时代语义一致（价格表+定价）。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { hashPasswordSync } from "../../api/services/passwords";
import { issueAccessToken } from "../../api/services/authToken";

vi.hoisted(() => {
  const root = process.env.FDE_TEST_ROOT;
  if (!root) throw new Error("The isolated test runner must provide a fixture directory");
  vi.stubEnv("DATABASE_PATH", `${root}/preview414.sqlite`);
});

const app = createApp();
const db = getDb();
const sqlite = getSqliteClient();
function client(token?: string) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => app.fetch(new Request(String(input), init)),
  })]});
}
const password = "test-fixture-password-123";
let lastUrl = "";
let lastMethod = "";
const spyClient = (token: string) => createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
  url: "http://fixture.invalid/api/trpc", transformer: superjson,
  headers: { Authorization: `Bearer ${token}` },
  fetch: async (input, init) => { lastUrl = String(input); lastMethod = (init as RequestInit | undefined)?.method ?? "GET"; return app.fetch(new Request(String(input), init)); },
})]});

beforeAll(async () => {
  // 人员库自愈迁移会先建记账表 schema_migrations，这里只把业务表视为“已被使用”。
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'schema_migrations'").all().length)
    throw Error("Refusing to reuse a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT preview414"));
afterEach(() => sqlite.exec("ROLLBACK TO preview414; RELEASE preview414"));
afterAll(() => {
  sqlite.close();
  vi.unstubAllEnvs();
});

// 构造与生产 quote 24（最长 22,208B URL）等价的超大 project config。
function oversizedProjectConfig() {
  const phases = Array.from({ length: 20 }, (_, p) => ({
    key: `phase-${p}`,
    name: `实施阶段 ${p + 1}：需求梳理与方案设计补充说明材料（用于重现生产长报价的 URL 长度问题）`,
    lines: Array.from({ length: 8 }, (_, i) => ({
      roleKey: "developer",
      days: 5 + i,
      note: `交付说明 ${p}-${i}：模块交付物清单、验收标准、培训场次安排、驻场支持范围与响应承诺、升级与补丁策略、数据迁移责任边界、现场实施排期、联调窗口、回滚预案与保密条款摘要（模拟生产报价明细长度的超长中文备注，需要足够长以重现 URL 22KB 量级超长问题，并保持与生产报价单结构一致的字段分布）。`,
    })),
  }));
  return { mode: "project" as const, taxMode: "inclusive" as const, manualDiscountPercent: 0, phases };
}

describe("quote.preview POST 根治（414）", () => {
  it("未登录调用被拒绝", async () => {
    await expect(client().quote.preview.mutate({ config: oversizedProjectConfig() })).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  });

  it("超大报价配置走 POST 请求体并正常预览", async () => {
    const user = db.insert(schema.users).values({ username: "preview414", role: "admin", status: "approved", passwordHash: hashPasswordSync(password) }).returning().get();
    const token = await issueAccessToken(user.id, user.tokenVersion);
    const config = oversizedProjectConfig();
    const serialized = JSON.stringify(config);
    expect(serialized.length).toBeGreaterThan(20_000); // 与生产最长 URL 同量级
    const result = await spyClient(token).quote.preview.mutate({ config });
    expect(lastMethod).toBe("POST");
    expect(lastUrl.length).toBeLessThan(200); // URL 不再携带报价数据
    expect(result.breakdown.totals.totalCents).toBeGreaterThan(0);
    expect(result.priceBookId).toBeGreaterThan(0);
  });

  it("中等长度报价同样可预览（中位 12,893B 场景）", async () => {
    const user = db.insert(schema.users).values({ username: "preview414b", role: "admin", status: "approved", passwordHash: hashPasswordSync(password) }).returning().get();
    const token = await issueAccessToken(user.id, user.tokenVersion);
    const config = oversizedProjectConfig();
    config.phases = config.phases.slice(0, 12);
    expect(JSON.stringify(config).length).toBeGreaterThan(10_000);
    const result = await spyClient(token).quote.preview.mutate({ config });
    expect(result.breakdown.totals.totalCents).toBeGreaterThan(0);
  });
});
