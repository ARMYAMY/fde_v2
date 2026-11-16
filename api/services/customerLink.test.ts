/**
 * 报价↔客户主档关联打通的单测（2026-11-16 主数据关联任务）：
 * - 模糊匹配规则（全角/空格/简称双向包含）
 * - createQuote 自动回填 customerGroupId（不传分组时按客户名匹配）
 * - updateQuoteMeta 编辑抬头自动回填
 * - listByCustomer 客户维度列表
 * - backfillQuoteCustomerLinks 存量回填幂等
 * 断言金额/修订/状态不被改动。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { defaultPriceBookRules, type ProductQuoteConfig, type QuoteConfig } from "@contracts/quote";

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

import { appRouter } from "../router";
import { backfillQuoteCustomerLinks, matchCustomerGroup, normalizeCustomerName } from "./customerLink";
import { getDb, getSqliteClient } from "../queries/connection";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT customer_link"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO customer_link; RELEASE customer_link");
});
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
  return db
    .insert(schema.users)
    .values({ username, passwordHash: "fixture-no-login", displayName: username, role, status: "approved" })
    .returning()
    .get();
}

function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({
    user,
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

function config(overrides: Partial<ProductQuoteConfig> = {}): QuoteConfig {
  return { mode: "product", editionKey: "standard", seats: 10, storageGb: 100, projects: 3, termMonths: 12, taxMode: "inclusive", addons: [], manualDiscountPercent: 0, ...overrides };
}

describe("customer name normalization & fuzzy matching", () => {
  const groups = [
    { id: 3, name: "云汉芯城", normalizedName: "云汉芯城" },
    { id: 5, name: "国金证券", normalizedName: "国金证券" },
  ];

  it("normalizes whitespace, case, full-width characters", () => {
    expect(normalizeCustomerName("  云汉 芯城　")).toBe("云汉芯城");
    expect(normalizeCustomerName("ＷＡＧＡＳ wagas")).toBe("wagaswagas");
  });

  it("matches exact and fuzzy (bidirectional contains)", () => {
    expect(matchCustomerGroup("云汉芯城", groups)?.id).toBe(3);
    expect(matchCustomerGroup("云汉芯城电子科技", groups)?.id).toBe(3); // 主档是简称
    expect(matchCustomerGroup("国金", groups)?.id).toBe(5); // 输入是简称
    expect(matchCustomerGroup("完全无关客户", groups)).toBeNull();
  });
});

describe("createQuote auto-links customer master data", () => {
  it("fills customerGroupId by fuzzy customer name when not provided, without touching amounts", async () => {
    const group = db.insert(schema.customerGroups).values({ name: "京东方集团", normalizedName: "京东方集团" }).returning().get();
    const owner = createUser("user", "create-link-owner");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "BOE 项目报价", customerName: "京东方集团", config: config() });
    expect(created.quote.customerGroupId).toBe(group.id);
    expect(created.quote.status).toBe("draft");
    expect(created.quote.currentRevisionNo).toBe(0);
    // 金额与其他未关联报价一致：同一 config 两单（一关联一自由文本）totalCents 相同
    const free = await api.quote.create({ title: "自由客户", customerName: "不存在主档", config: config() });
    expect(free.quote.customerGroupId).toBeNull();
    expect(free.quote.totalCents).toBe(created.quote.totalCents);
  });
});

describe("updateQuoteMeta auto-links on rename", () => {
  it("backfills customerGroupId when the new customer name matches master data", async () => {
    const group = db.insert(schema.customerGroups).values({ name: "国金证券", normalizedName: "国金证券" }).returning().get();
    const owner = createUser("user", "meta-link-owner");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "证券项目", customerName: "随便写的客户", config: config() });
    const updated = await api.quote.updateMeta({ quoteId: created.quote.id, title: "证券项目", customerName: "国金证券" });
    expect(updated.customerGroupId).toBe(group.id);
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.quote.customerGroupId).toBe(group.id);
    expect(detail.currentRevision?.revisionNo).toBe(created.revision.revisionNo);
    expect(detail.currentRevision?.totalCents).toBe(created.quote.totalCents);
  });
});

describe("listByCustomer", () => {
  it("lists all quotes of the customer group with status, and rejects unknown group", async () => {
    const group = db.insert(schema.customerGroups).values({ name: "寿仙谷", normalizedName: "寿仙谷" }).returning().get();
    const owner = createUser("user", "list-by-customer-owner");
    const api = callerFor(owner);
    await api.quote.create({ title: "知识库一期", customerName: "寿仙谷", config: config() });
    await api.quote.create({ title: "知识库二期", customerName: "寿仙谷", config: config({ seats: 20 }) });
    await api.quote.create({ title: "其他客户", customerName: "路人", config: config() });
    const result = await api.quote.listByCustomer({ customerGroupId: group.id });
    expect(result.customerGroup.name).toBe("寿仙谷");
    expect(result.items.map(item => item.title).sort()).toEqual(["知识库一期", "知识库二期"]);
    expect(result.items.every(item => item.id != null)).toBe(true);
    await expect(api.quote.listByCustomer({ customerGroupId: 999999 })).rejects.toThrow(/不存在/);
  });
});

describe("backfillQuoteCustomerLinks is idempotent", () => {
  it("backfills NULL links once, writes audit events, and no-ops on second run", async () => {
    const group = db.insert(schema.customerGroups).values({ name: "腾讯", normalizedName: "腾讯" }).returning().get();
    const owner = createUser("user", "backfill-owner");
    const api = callerFor(owner);
    const a = await api.quote.create({ title: "A 报价", customerName: "腾讯", config: config() });
    const b = await api.quote.create({ title: "B 报价", customerName: "无关客户", config: config() });
    // 手工清空模拟历史数据
    db.update(schema.quotes).set({ customerGroupId: null }).where(eqId(a.quote.id)).run();
    db.update(schema.quotes).set({ customerGroupId: null }).run();
    const first = backfillQuoteCustomerLinks();
    expect(first.updated).toBe(1);
    expect(first.details[0].quoteId).toBe(a.quote.id);
    expect(first.details[0].customerGroupId).toBe(group.id);
    const events = db.select().from(schema.quoteEvents).all();
    expect(events.some(event => event.quoteId === a.quote.id && event.eventType === "customer_linked")).toBe(true);
    // 金额与状态不受回填影响
    const detail = await api.quote.get({ quoteId: a.quote.id });
    expect(detail.quote.totalCents).toBe(a.quote.totalCents);
    expect(detail.quote.status).toBe("draft");
    // 第二遍：幂等，无新增
    const second = backfillQuoteCustomerLinks();
    expect(second.updated).toBe(0);
    expect(db.select({ v: schema.quotes.customerGroupId }).from(schema.quotes).all().filter(row => row.v === group.id).length).toBe(1);
    void b;
  });
});

// 局部 helper：避免引入 drizzle eq 名与 mock 冲突
import { eq } from "drizzle-orm";
function eqId(id: number) {
  return eq(schema.quotes.id, id);
}
