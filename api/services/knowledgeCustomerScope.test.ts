/**
 * #48 回归：客户实体 + 知识类型收口。
 * 两个客户写入完全相同的痛点/风险/商机文本，验证问答只返回被点名客户的对应 source_type。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

const llm = vi.hoisted(() => ({ chatText: vi.fn(async () => "MOCK_ANSWER") }));
vi.mock("../lib/llm", () => ({ chatText: llm.chatText }));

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
import { getDb, getSqliteClient } from "../queries/connection";
import { rebuildKnowledgeIndex } from "./knowledgeIndex";
import { detectKnowledgeSourceTypes } from "./knowledgePolicy";
import {
  detectUnmatchedCustomerMention,
  resolveKnowledgeCustomerScope,
} from "./knowledgeCustomerScope";

const db = getDb();
const sqlite = getSqliteClient();
const customerIds: Record<"alpha" | "beta", number> = { alpha: 0, beta: 0 };

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);

  const groups = db
    .insert(schema.customerGroups)
    .values([
      { name: "甲公司", normalizedName: "甲公司" },
      { name: "乙公司", normalizedName: "乙公司" },
    ])
    .returning()
    .all();
  const customers = db
    .insert(schema.customers)
    .values([
      {
        slug: "alpha",
        name: "甲公司",
        industry: "制造业",
        data: { customer_profile: { name: "甲公司", aliases: ["甲客户"] } },
        customerGroupId: groups[0].id,
      },
      {
        slug: "beta",
        name: "乙公司",
        industry: "制造业",
        data: { customer_profile: { name: "乙公司", aliases: ["乙客户"] } },
        customerGroupId: groups[1].id,
      },
    ])
    .returning()
    .all();
  customerIds.alpha = customers[0].id;
  customerIds.beta = customers[1].id;

  const identicalPain = "交付周期太长，项目排期经常延期";
  const identicalRisk = "数据安全合规风险";
  const identicalOpportunity = "智能客服商机";
  db.insert(schema.painPoints).values([
    { customerId: customers[0].id, pain: identicalPain },
    { customerId: customers[1].id, pain: identicalPain },
  ]).run();
  db.insert(schema.riskItems).values([
    { customerId: customers[0].id, risk: identicalRisk },
    { customerId: customers[1].id, risk: identicalRisk },
  ]).run();
  db.insert(schema.aiOpportunities).values([
    { customerId: customers[0].id, scenario: identicalOpportunity },
    { customerId: customers[1].id, scenario: identicalOpportunity },
  ]).run();

  rebuildKnowledgeIndex();
}, 30_000);

afterAll(() => sqlite.close());

function caller() {
  return appRouter.createCaller({
    user: { id: 1, username: "knowledge-fixture", displayName: null, role: "admin" },
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

describe("knowledge query customer and source-type scope", () => {
  it("extracts the longest unique customer alias and the asked source type", () => {
    expect(resolveKnowledgeCustomerScope("甲客户的痛点")).toMatchObject({
      customerId: customerIds.alpha,
      customerName: "甲公司",
      matchedAlias: "甲客户",
    });
    expect(detectKnowledgeSourceTypes("甲客户的痛点")).toEqual(["pain_point"]);
    expect(detectKnowledgeSourceTypes("甲客户的商机")).toEqual(["ai_opportunity"]);
    expect(detectUnmatchedCustomerMention("丙客户的痛点")).toBe("丙客户");
    expect(detectUnmatchedCustomerMention("哪些客户的痛点最多")).toBeNull();
  });

  it("returns only customer A pain points when both customers store identical text", async () => {
    const result = await caller().knowledgeBase.ask({ query: "甲客户的痛点" });
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.every((source) => source.customerId === customerIds.alpha)).toBe(true);
    expect(result.sources.every((source) => source.customerName === "甲公司")).toBe(true);
    expect(new Set(result.sources.map((source) => source.sourceType))).toEqual(new Set(["pain_point"]));
    expect(result.sources.some((source) => source.customerId === customerIds.beta)).toBe(false);
  });

  it("returns only customer A AI opportunities and never customer B", async () => {
    const result = await caller().knowledgeBase.ask({ query: "甲客户的商机" });
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.every((source) => source.customerId === customerIds.alpha)).toBe(true);
    expect(result.sources.every((source) => source.customerName === "甲公司")).toBe(true);
    expect(new Set(result.sources.map((source) => source.sourceType))).toEqual(
      new Set(["ai_opportunity"]),
    );
    expect(result.sources.some((source) => source.customerId === customerIds.beta)).toBe(false);
  });

  it("returns only customer A risks and never customer B", async () => {
    const result = await caller().knowledgeBase.ask({ query: "甲客户的风险" });
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.every((source) => source.customerId === customerIds.alpha)).toBe(true);
    expect(new Set(result.sources.map((source) => source.sourceType))).toEqual(new Set(["risk"]));
    expect(result.sources.some((source) => source.customerId === customerIds.beta)).toBe(false);
  });

  it("returns empty sources with an explicit no-data hint for an unknown customer", async () => {
    llm.chatText.mockClear();
    const result = await caller().knowledgeBase.ask({ query: "丙客户的痛点" });
    expect(result.sources).toEqual([]);
    expect(result.answer).toContain("该客户暂无此类数据");
    expect(result.answer).toContain("丙客户");
    expect(llm.chatText).not.toHaveBeenCalled();
  });

  it("keeps the customer scope when the named customer has none of the requested type", async () => {
    llm.chatText.mockClear();
    const result = await caller().knowledgeBase.ask({ query: "甲客户的 FAQ" });
    expect(result.sources).toEqual([]);
    expect(result.answer).toContain("该客户暂无此类数据");
    expect(result.answer).toContain("甲公司");
    expect(llm.chatText).not.toHaveBeenCalled();
  });
});
