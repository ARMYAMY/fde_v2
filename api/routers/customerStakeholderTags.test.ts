import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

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
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT customer_stakeholder_tags"));
afterEach(() => sqlite.exec("ROLLBACK TO customer_stakeholder_tags; RELEASE customer_stakeholder_tags"));
afterAll(() => sqlite.close());

function createCaller(username: string) {
  const user = db.insert(schema.users).values({
    username,
    passwordHash: "fixture",
    displayName: username,
    role: "user",
    status: "approved",
  }).returning().get();
  return {
    user,
    api: appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() }),
  };
}

const aiStakeholder = {
  role: "CTO",
  speaker: "发言者 1",
  influence: "medium-high",
  attitude: "谨慎",
  concerns: ["预算", "交付周期"],
  evidence: { speaker: "发言者 1", quote: "先看效果再决定预算", conclusion: "预算审批在技术验证后" },
};

describe("customer.update 关键人标签映射", () => {
  it("保存手动新增标签并保持 AI 结构兼容，读取时三类标签均在", async () => {
    const { api, user } = createCaller("stakeholder-owner");
    const master = await api.customerGroup.createMaster({ name: "合成客户" });
    const privacy = await api.customerGroup.getContactPrivacy({ groupId: master.id });
    // This regression checks raw tag compatibility independently of the privacy default.
    await api.customerGroup.setContactPrivacy({ groupId: master.id, anonymous: false,
      expectedVersion: privacy.version, expectedOwnerUserId: user.id, operationId: randomUUID() });
    await api.customer.createFromPack({
      slug: "stakeholder-fixture",
      name: "合成客户",
      customerGroupId: master.id,
      data: { customer_summary: "合成知识包", stakeholders: [aiStakeholder] },
    });

    await api.customer.update({
      slug: "stakeholder-fixture",
      data: {
        customer_summary: "合成知识包",
        stakeholders: [
          aiStakeholder,
          {
            role: "",
            influence: "high",
            attitude: "积极推动",
            concerns: ["交付周期", "数据安全"],
            evidence_quote: "必须支持私有化部署",
          },
          {
            role: "业务负责人",
            influence: "medium",
            attitude: "",
            concerns: "合规、交付",
            evidence_quote: "",
          },
          {
            role: "",
            influence: "medium",
            attitude: "",
            concerns: [],
            evidence_quote: "",
          },
        ],
      },
    });

    const rows = await api.customer.listByName({ name: "合成客户" });
    const saved = (rows[0].data as Record<string, unknown>).stakeholders as Array<Record<string, unknown>>;
    expect(saved).toHaveLength(3);

    expect(saved[0]).toMatchObject({
      role: "CTO",
      influence: "medium-high",
      attitude: "谨慎",
      concerns: ["预算", "交付周期"],
      evidence: aiStakeholder.evidence,
      evidence_quote: "先看效果再决定预算",
    });
    expect(saved[1]).toMatchObject({
      role: "",
      influence: "high",
      attitude: "积极推动",
      concerns: ["交付周期", "数据安全"],
      evidence_quote: "必须支持私有化部署",
    });
    expect(saved[2]).toMatchObject({
      role: "业务负责人",
      influence: "medium",
      concerns: ["合规", "交付"],
    });
  });

  it("拒绝非数组 stakeholders 时保持其余 data 不变", async () => {
    const { api } = createCaller("stakeholder-legacy");
    await api.customer.createFromPack({
      slug: "legacy-fixture",
      name: "旧客户",
      data: { customer_summary: "旧知识包" },
    });

    await api.customer.update({
      slug: "legacy-fixture",
      data: { customer_summary: "更新后的摘要", stakeholders: "旧格式" },
    });

    const rows = await api.customer.listByName({ name: "旧客户" });
    expect((rows[0].data as Record<string, unknown>).customer_summary).toBe("更新后的摘要");
    expect((rows[0].data as Record<string, unknown>).stakeholders).toBe("旧格式");
  });
});
