import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { migrateUserPermissions } from "../services/permissionGrants";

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

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateUserPermissions(sqlite);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT aggregate_faq_risk_test"));
afterEach(() => sqlite.exec("ROLLBACK TO aggregate_faq_risk_test; RELEASE aggregate_faq_risk_test"));
afterAll(() => sqlite.close());

function caller() {
  return appRouter.createCaller({
    user: {
      id: 1,
      role: "user",
      username: "faq-risk-tester",
      displayName: "FAQ 风险测试",
      status: "approved",
      passwordChangeOnly: false,
    },
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  } as never);
}

function createCustomer() {
  // 拜访记录写权限按 customers.user_id 归属（#79）：测试客户须归当前调用者，否则写操作会被拒绝。
  return db
    .insert(schema.customers)
    .values({ slug: "faq-risk-customer", name: "FAQ 风险测试客户", data: {}, source: "upload", userId: 1 })
    .returning()
    .get();
}

describe("aggregate FAQ 风险输入校验", () => {
  it("接受 low/medium/high 枚举并正常落库与读取", async () => {
    const customer = createCustomer();
    await caller().aggregate.createFaqItem({
      customerId: customer.id,
      question: "枚举风险问题",
      answer: "枚举风险回答",
      risk: "high",
    });
    const rows = await caller().aggregate.listAllFaqItems();
    const created = rows.find(row => row.question === "枚举风险问题");
    expect(created?.risk).toBe("high");
  });

  it("非法风险值返回 BAD_REQUEST，且不会写入自由文本", async () => {
    const customer = createCustomer();
    await expect(
      caller().aggregate.createFaqItem({
        customerId: customer.id,
        question: "非法风险问题",
        answer: "非法风险回答",
        // 故意传入非法值，验证服务端拒绝
        risk: "严重" as never,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const rows = await caller().aggregate.listAllFaqItems();
    expect(rows.some(row => row.question === "非法风险问题")).toBe(false);
  });

  it("更新风险同样只接受枚举，非法值返回 BAD_REQUEST 且保持原值", async () => {
    const customer = createCustomer();
    await caller().aggregate.createFaqItem({
      customerId: customer.id,
      question: "待更新风险问题",
      answer: "待更新风险回答",
      risk: "high",
    });
    const rows = await caller().aggregate.listAllFaqItems();
    const target = rows.find(row => row.question === "待更新风险问题")!;

    await expect(
      caller().aggregate.updateFaqItem({ id: target.id, risk: "高风险" as never }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const afterRejected = await caller().aggregate.listAllFaqItems();
    expect(afterRejected.find(row => row.id === target.id)?.risk).toBe("high");

    await caller().aggregate.updateFaqItem({ id: target.id, risk: "medium" });
    const afterAccepted = await caller().aggregate.listAllFaqItems();
    expect(afterAccepted.find(row => row.id === target.id)?.risk).toBe("medium");
  });

  it("历史自由文本风险仍可读取（兼容现有数据）", async () => {
    const customer = createCustomer();
    db.insert(schema.faqItems)
      .values({
        customerId: customer.id,
        question: "历史中文风险问题",
        answer: "历史回答",
        risk: "高风险",
      })
      .run();

    const rows = await caller().aggregate.listAllFaqItems();
    const legacy = rows.find(row => row.question === "历史中文风险问题");
    expect(legacy?.risk).toBe("高风险");

    // 兼容读取不等于允许写入：更新该记录时仍需传枚举值。
    await expect(
      caller().aggregate.updateFaqItem({ id: legacy!.id, risk: "高风险" as never }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const stillLegacy = await caller().aggregate.listAllFaqItems();
    expect(stillLegacy.find(row => row.id === legacy!.id)?.risk).toBe("高风险");
  });
});
