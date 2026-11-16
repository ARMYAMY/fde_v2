/**
 * 合同初稿服务层测试：迁移幂等、生成/派生、状态机、内部术语守卫、重新生成、模板读写。
 * 复用 quoteService.test.ts 的内存库范式（mock connection + drizzle-kit 建表 + SAVEPOINT 回滚）。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import * as schema from "@db/schema";
import {
  computeQuote,
  defaultPriceBookRules,
  type QuoteConfig,
} from "@contracts/quote";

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

import {
  changeContractStatus,
  createContractFromQuote,
  getQuoteContract,
  listContracts,
  regenerateFromQuote,
  saveContractDraft,
} from "./quoteContractService";
import {
  CONTRACT_TEMPLATE_KEY,
  DEFAULT_CONTRACT_TEMPLATE,
  loadCompanyProfile,
  loadContractTemplate,
  saveContractTemplate,
} from "./quoteContractTemplate";
import { getDb, getSqliteClient } from "../queries/connection";
import { quoteSettings } from "@db/schema";
import { eq } from "drizzle-orm";
import { migrateQuoteContractSchema, quoteContracts, MIGRATION_ID } from "./quoteContractSchema";

const db = getDb();
const sqlite = getSqliteClient();

const ADMIN = { id: 1, role: "admin", displayName: "管理员" };
const OWNER = { id: 2, role: "user", displayName: "负责人" };
const OTHER = { id: 3, role: "user", displayName: "路人" };

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT contract_test"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO contract_test; RELEASE contract_test");
});
afterAll(() => sqlite.close());

function insertUser(id: number, role: "user" | "admin", username: string) {
  db
    .insert(schema.users)
    .values({ id, username, displayName: username, role, passwordHash: "fixture-no-login", status: "approved" })
    .run();
}

/** 建一条带 revision 的报价（产品模式，含税），返回 quoteId。 */
function insertQuote(): number {
  const config: QuoteConfig = {
    mode: "product",
    editionKey: "standard",
    seats: 20,
    storageGb: 500,
    projects: 5,
    termMonths: 12,
    taxMode: "exclusive",
    addons: [],
    manualDiscountPercent: 0,
  } as unknown as QuoteConfig;
  const priced = computeQuote(config, defaultPriceBookRules(), 1);
  const breakdown = priced;
  const inserted = db
    .insert(schema.quotes)
    .values({
      quoteNo: "QT-20261116-0001",
      title: "AI 智能体平台",
      customerName: "某某集团",
      customerGroupId: null,
      ownerUserId: OWNER.id,
      status: "draft",
      currency: "CNY",
      presentationJson: { validUntil: "2026-12-16", deliveryScope: "平台部署与培训", showLineExplanations: false },
      currentRevisionNo: 1,
      totalCents: breakdown.totals.totalCents,
      createdBy: OWNER.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning({ id: schema.quotes.id })
    .get();
  db
    .insert(schema.quotePriceBooks)
    .values({
      name: "测试价目表",
      version: 1,
      status: "active",
      currency: "CNY",
      rulesJson: defaultPriceBookRules(),
      contentHash: "hash",
      note: null,
      createdBy: OWNER.id,
    })
    .run();
  db
    .insert(schema.quoteRevisions)
    .values({
      quoteId: inserted.id,
      revisionNo: 1,
      priceBookId: 1,
      priceBookVersion: 1,
      priceBookHash: "hash",
      pricingVersion: "v8",
      inputJson: config,
      breakdownJson: breakdown,
      subtotalCents: breakdown.totals.subtotalCents,
      discountCents: breakdown.totals.discountCents,
      taxCents: breakdown.totals.taxCents,
      totalCents: breakdown.totals.totalCents,
      contentHash: "hash2",
      changeNote: null,
      createdBy: OWNER.id,
      createdAt: new Date(),
    })
    .run();
  return inserted.id;
}

describe("合同持久化与迁移", () => {
  it("迁移幂等：重复执行无副作用", () => {
    migrateQuoteContractSchema(sqlite);
    const applied = sqlite.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(MIGRATION_ID);
    expect(applied).toBeTruthy();
    // 第二次执行不报错。
    expect(() => migrateQuoteContractSchema(sqlite)).not.toThrow();
    const count = sqlite.prepare("SELECT COUNT(*) AS n FROM quote_contracts").get() as { n: number };
    expect(count.n).toBe(0);
  });
});

describe("模板与公司抬头", () => {
  it("默认模板可解析，未配置时回落默认", () => {
    const template = loadContractTemplate();
    expect(template.paymentTerms).toBe(DEFAULT_CONTRACT_TEMPLATE.paymentTerms);
    expect(template.paymentTerms.length).toBeGreaterThan(20);
  });

  it("saveContractTemplate 拒绝非管理员并写入 settings", () => {
    expect(() => saveContractTemplate(OTHER, { ...DEFAULT_CONTRACT_TEMPLATE, warranty: "custom" })).toThrow();
    saveContractTemplate(ADMIN, { ...DEFAULT_CONTRACT_TEMPLATE, warranty: "质保期 24 个月" });
    expect(loadContractTemplate().warranty).toBe("质保期 24 个月");
    const row = db.select().from(quoteSettings).where(eq(quoteSettings.key, CONTRACT_TEMPLATE_KEY)).get();
    expect(row).toBeTruthy();
  });

  it("公司抬头默认值与确认单 VENDOR_PARTY 一致", () => {
    expect(loadCompanyProfile().name).toBe("神州数码集团 · 神州鲲泰 · FDE 技术交付中心");
  });
});

describe("生成与派生", () => {
  it("从报价生成合同：金额派生与 breakdown 一致，编号 CT- 前缀", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const result = await createContractFromQuote(OWNER, { quoteId });
    expect(result.contractNo).toMatch(/^CT-\d{8}-\d{4}$/);
    const doc = await getQuoteContract(OWNER, result.contractId);
    expect(doc.status).toBe("draft");
    expect(doc.editable).toBe(true);
    expect(doc.quoteNo).toBe("QT-20261116-0001");
    expect(doc.amounts.currency).toBe("CNY");
    expect(doc.amounts.subtotalText).toMatch(/^¥[\d,]+\.\d{2}$/);
    expect(doc.amounts.totalText).toMatch(/^¥[\d,]+\.\d{2}$/);
    // 金额派生自 breakdown.totals（后端唯一事实源）。
    const revision = db.select().from(schema.quoteRevisions).where(eq(schema.quoteRevisions.quoteId, quoteId)).get();
    const subtotalText = "¥" + (revision!.subtotalCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    expect(doc.amounts.subtotalText).toBe(subtotalText);
    // 明细行来自对客口径，数量与 breakdown.lines 一致量级。
    expect(doc.lines.length).toBeGreaterThan(0);
    for (const line of doc.lines) {
      expect(line.amountText).toMatch(/^¥[\d,]+\.\d{2}$/);
    }
    expect(doc.content.template.paymentTerms).toContain("付款节点");
  });

  it("非负责人不能编辑；负责人可以编辑正文", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    insertUser(3, "user", "other");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const doc = await getQuoteContract(OTHER, contractId);
    expect(doc.editable).toBe(false);
    await expect(
      saveContractDraft(OTHER, { contractId, content: doc.content }),
    ).rejects.toThrow(/只有报价负责人或管理员/);
    const saved = await saveContractDraft(OWNER, {
      contractId,
      content: { ...doc.content, template: { ...doc.content.template, confidentiality: "双方对商业秘密保密 5 年。" } },
    });
    expect(saved.savedAt).toBeTruthy();
    const reread = await getQuoteContract(OWNER, contractId);
    expect(reread.content.template.confidentiality).toBe("双方对商业秘密保密 5 年。");
  });

  it("正文命中内部术语直接拒绝", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const doc = await getQuoteContract(OWNER, contractId);
    await expect(
      saveContractDraft(OWNER, { contractId, content: { ...doc.content, background: "本项目毛利红线 35%" } }),
    ).rejects.toThrow(/内部核算信息/);
  });

  it("状态机：draft→finalized→signed；signed 终态；非法跳转拒绝", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    await expect(changeContractStatus(OWNER, { contractId, status: "signed" })).rejects.toThrow(/不能变更/);
    await changeContractStatus(OWNER, { contractId, status: "finalized", note: "定稿" });
    await changeContractStatus(OWNER, { contractId, status: "signed" });
    const doc = await getQuoteContract(OWNER, contractId);
    expect(doc.status).toBe("signed");
    expect(doc.editable).toBe(false);
    await expect(
      saveContractDraft(OWNER, { contractId, content: doc.content }),
    ).rejects.toThrow(/已签署/);
    await expect(changeContractStatus(OWNER, { contractId, status: "draft" })).rejects.toThrow(/不能变更/);
  });

  it("重新生成：新记录新编号，旧记录保留", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const first = await createContractFromQuote(OWNER, { quoteId });
    const second = await regenerateFromQuote(OWNER, { quoteId });
    expect(second.contractId).not.toBe(first.contractId);
    expect(second.contractNo).not.toBe(first.contractNo);
    const rows = db.select().from(quoteContracts).where(eq(quoteContracts.quoteId, quoteId)).all();
    expect(rows.length).toBe(2);
  });

  it("列表：金额/负责人关联派生，状态过滤生效", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const all = await listContracts({ limit: 30 });
    expect(all.items.length).toBeGreaterThanOrEqual(1);
    const item = all.items.find(entry => entry.id === contractId)!;
    expect(item.ownerName).toBe("owner");
    expect(item.totalText).toMatch(/^¥/);
    expect(item.statusLabel).toBe("草稿");
    const voidOnly = await listContracts({ status: "void", limit: 30 });
    expect(voidOnly.items.length).toBe(0);
    const searchHit = await listContracts({ search: "某某", limit: 30 });
    expect(searchHit.items.length).toBe(1);
  });
});
