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
import type { ContractContent } from "@contracts/quoteContract";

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
  saveCompanyProfile,
  saveContractTemplate,
} from "./quoteContractTemplate";
import { getDb, getSqliteClient } from "../queries/connection";
import { quoteSettings } from "@db/schema";
import { changeQuoteStatus, getQuoteDetail } from "./quoteService";
import { loadQuoteConfirmation, saveQuoteConfirmationItems } from "./quoteConfirmationService";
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
    expect(template.payment).toBe(DEFAULT_CONTRACT_TEMPLATE.payment);
    expect(template.payment.length).toBeGreaterThan(20);
  });

  it("saveContractTemplate 拒绝非管理员并写入 settings", () => {
    expect(() => saveContractTemplate(OTHER, { ...DEFAULT_CONTRACT_TEMPLATE, otherTerms: "custom" })).toThrow();
    saveContractTemplate(ADMIN, { ...DEFAULT_CONTRACT_TEMPLATE, otherTerms: "质保期 24 个月" });
    expect(loadContractTemplate().otherTerms).toBe("质保期 24 个月");
    const row = db.select().from(quoteSettings).where(eq(quoteSettings.key, CONTRACT_TEMPLATE_KEY)).get();
    expect(row).toBeTruthy();
  });

  it("公开版使用演示抬头并留空收款信息", () => {
    expect(loadCompanyProfile().name).toBe("演示科技有限公司");
    expect(loadCompanyProfile().bankAccount).toBe("");
    expect(loadCompanyProfile().bankCode).toBe("");
    expect(loadCompanyProfile().bankName).toBe("");
    expect(loadCompanyProfile().address).toBe("");
  });

  it("管理员仍可配置私有抬头和收款字段，普通用户不能覆盖", () => {
    const profile = {
      name: "测试配置企业",
      bankName: "测试开户行",
      bankAccount: "DEMO-ACCOUNT-001",
      bankCode: "DEMO-BANK-001",
    };
    expect(() => saveCompanyProfile(OTHER, profile)).toThrow();
    saveCompanyProfile(ADMIN, profile);
    expect(loadCompanyProfile()).toMatchObject(profile);
  });
});

describe("生成与派生", () => {
  it("拒绝非负责人生成或重新生成合同", async () => {
    insertUser(2, "user", "owner"); insertUser(3, "user", "other");
    const quoteId = insertQuote();
    await expect(createContractFromQuote(OTHER, { quoteId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(regenerateFromQuote(OTHER, { quoteId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("需审批或待审批的报价不能生成合同，批准通过后才可生成", async () => {
    insertUser(1, "admin", "admin"); insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const revision = db.select().from(schema.quoteRevisions).where(eq(schema.quoteRevisions.quoteId, quoteId)).get()!;
    // 折扣触发审批：未提交审批时也不能先出合同。
    db.update(schema.quoteRevisions)
      .set({ breakdownJson: { ...revision.breakdownJson, flags: { ...revision.breakdownJson.flags, requiresApproval: true, requiresApprovalFromDiscount: true } } })
      .where(eq(schema.quoteRevisions.id, revision.id))
      .run();
    await expect(createContractFromQuote(OWNER, { quoteId })).rejects.toThrow(/尚未审批通过/);

    await changeQuoteStatus(OWNER, { quoteId, expectedRevisionNo: 1, status: "pending_approval" });
    await expect(createContractFromQuote(OWNER, { quoteId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(regenerateFromQuote(OWNER, { quoteId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    // 两段式审批：管理员批准后再标记发送，审批记录绑定当前版本才允许生成合同。
    await changeQuoteStatus(ADMIN, { quoteId, expectedRevisionNo: 1, status: "approved" });
    await changeQuoteStatus(ADMIN, { quoteId, expectedRevisionNo: 1, status: "sent" });
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    expect(contractId).toBeGreaterThan(0);
  });

  it("未审批报价不能借合同定稿绕过门禁；签署后金额绑定签署版本", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const revision = db.select().from(schema.quoteRevisions).where(eq(schema.quoteRevisions.quoteId, quoteId)).get()!;
    db.update(schema.quoteRevisions).set({ breakdownJson: { ...revision.breakdownJson, flags: { ...revision.breakdownJson.flags, belowRedline: true } } }).where(eq(schema.quoteRevisions.id, revision.id)).run();
    await expect(changeContractStatus(OWNER, { contractId, status: "finalized" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(getQuoteContract(OWNER, contractId, true)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    db.update(schema.quoteRevisions).set({ breakdownJson: revision.breakdownJson }).where(eq(schema.quoteRevisions.id, revision.id)).run();
    await changeContractStatus(OWNER, { contractId, status: "finalized" });
    await changeContractStatus(OWNER, { contractId, status: "signed" });
    const signed = await getQuoteContract(OWNER, contractId);
    db.insert(quoteSettings).values({ key: "company.profile", value: JSON.stringify({ name: "签署后修改的抬头" }) }).onConflictDoUpdate({ target: quoteSettings.key, set: { value: JSON.stringify({ name: "签署后修改的抬头" }) } }).run();
    const { id: _id, ...copy } = revision;
    db.insert(schema.quoteRevisions).values({ ...copy, revisionNo: 2, totalCents: 999, breakdownJson: { ...revision.breakdownJson, totals: { ...revision.breakdownJson.totals, totalCents: 999 } } }).run();
    db.update(schema.quotes).set({ currentRevisionNo: 2, totalCents: 999 }).where(eq(schema.quotes.id, quoteId)).run();
    const reread = await getQuoteContract(OWNER, contractId);
    expect(reread.revisionNo).toBe(1);
    expect(reread.amounts).toEqual(signed.amounts);
    expect(reread.vendor).toEqual(signed.vendor);
    expect(reread.content).toEqual(signed.content);
    expect((await listContracts(OWNER, { limit: 30 })).items[0].totalText).toBe(signed.amounts.totalText);
  });

  it("定稿固定资料和金额，报价更新不能换件签署，定稿正文须退回草稿后编辑", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const oldDraft = await getQuoteContract(OWNER, contractId);
    db.update(schema.quotes).set({ presentationJson: { showLineExplanations: false, contactName: "定稿联系人" } }).where(eq(schema.quotes.id, quoteId)).run();
    await expect(changeContractStatus(OWNER, { contractId, status: "finalized", editToken: oldDraft.editToken })).rejects.toMatchObject({ code: "CONFLICT" });
    const draft = await getQuoteContract(OWNER, contractId);
    await changeContractStatus(OWNER, { contractId, status: "finalized", editToken: draft.editToken });
    const finalized = await getQuoteContract(OWNER, contractId, true);
    expect(finalized).toMatchObject({ editable: false, revisionNo: 1, customer: { contactName: "定稿联系人" } });
    await expect(saveContractDraft(OWNER, { contractId, content: draft.content })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { id: _id, ...revision } = db.select().from(schema.quoteRevisions).where(eq(schema.quoteRevisions.quoteId, quoteId)).get()!;
    db.insert(schema.quoteRevisions).values({ ...revision, revisionNo: 2, totalCents: 999 }).run();
    db.update(schema.quotes).set({ currentRevisionNo: 2, totalCents: 999, presentationJson: { showLineExplanations: false, contactName: "新版联系人" } }).where(eq(schema.quotes.id, quoteId)).run();
    await changeContractStatus(OWNER, { contractId, status: "signed", editToken: finalized.editToken });
    expect(await getQuoteContract(OWNER, contractId, true)).toMatchObject({ status: "signed", revisionNo: 1, amounts: finalized.amounts, customer: finalized.customer });
  });

  it("旧定稿须重新定稿，作废合同只供内部留档", async () => {
    insertUser(2, "user", "owner");
    const { contractId } = await createContractFromQuote(OWNER, { quoteId: insertQuote() });
    db.update(quoteContracts).set({ status: "finalized" }).where(eq(quoteContracts.id, contractId)).run();
    await expect(changeContractStatus(OWNER, { contractId, status: "signed" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await changeContractStatus(OWNER, { contractId, status: "draft" });
    await changeContractStatus(OWNER, { contractId, status: "void" });
    expect((await getQuoteContract(OWNER, contractId)).status).toBe("void");
    await expect(getQuoteContract(OWNER, contractId, true)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("模板和联系人/地址不能绕过内部术语守卫", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    expect(() => saveContractTemplate(ADMIN, { ...DEFAULT_CONTRACT_TEMPLATE, payment: "内部成本 1000 元" })).toThrow(/内部核算信息/);
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const doc = await getQuoteContract(OWNER, contractId);
    for (const key of ["customerAddress", "customerContactText"] as const) {
      await expect(saveContractDraft(OWNER, { contractId, content: { ...doc.content, meta: { ...doc.content.meta, [key]: "毛利 35%" } } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("采购订单行备注自动过滤内部敏感核算术语", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    // 注入带有内部成本备注的明细
    const rev = db.select().from(schema.quoteRevisions).where(eq(schema.quoteRevisions.quoteId, quoteId)).get()!;
    const bd = rev.breakdownJson;
    const modifiedLines = bd.lines.map(l => ({ ...l, note: "实施人天；内部成本率 35%，底价不向客户披露。" }));
    db.update(schema.quoteRevisions).set({ breakdownJson: { ...bd, lines: modifiedLines } }).where(eq(schema.quoteRevisions.id, rev.id)).run();

    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const contract = await getQuoteContract(OWNER, contractId);
    const poRemarks = [...contract.purchaseOrder.annualLines, ...contract.purchaseOrder.customLines].map(l => l.remark);
    for (const rem of poRemarks) {
      expect(rem).not.toContain("成本");
      expect(rem).not.toContain("底价");
      expect(rem).not.toContain("毛利");
    }
  });

  it("并发签署后迟到的正文保存不能解锁或覆盖合同", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const doc = await getQuoteContract(OWNER, contractId);
    const pending = saveContractDraft(OWNER, { contractId, content: { ...doc.content, background: "迟到的编辑" } });
    db.update(quoteContracts).set({ status: "signed" }).where(eq(quoteContracts.id, contractId)).run();
    await expect(pending).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await getQuoteContract(OWNER, contractId)).content.background).toBe(doc.content.background);
  });

  it("已完成的另一页保存使旧页面令牌失效", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const old = await getQuoteContract(OWNER, contractId);
    await saveContractDraft(OWNER, { contractId, editToken: old.editToken, content: { ...old.content, background: "新页面已保存" } });
    await expect(saveContractDraft(OWNER, { contractId, editToken: old.editToken, content: old.content })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(changeContractStatus(OWNER, { contractId, editToken: old.editToken, status: "finalized" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("当前版本读取不加载历史/事件；修订后不复用旧版人工确认事项", async () => {
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    await saveQuoteConfirmationItems(OWNER, { quoteId, items: [{ id: "manual", ruleKey: "manual", topic: "旧版专用", question: "旧版范围？", assumption: "旧版", replyMode: "yes_no_note", source: "manual" }] });
    expect((await loadQuoteConfirmation(quoteId)).itemsEdited).toBe(true);
    const revision = db.select().from(schema.quoteRevisions).where(eq(schema.quoteRevisions.quoteId, quoteId)).get()!;
    for (let revisionNo = 2; revisionNo <= 40; revisionNo++) {
      const { id: _id, ...copy } = revision;
      db.insert(schema.quoteRevisions).values({ ...copy, revisionNo }).run();
    }
    db.update(schema.quotes).set({ currentRevisionNo: 40 }).where(eq(schema.quotes.id, quoteId)).run();
    const prepares = vi.spyOn(sqlite, "prepare");
    const all = await getQuoteDetail(quoteId);
    expect(prepares.mock.calls.filter(([query]) => /from "quote_price_books"/i.test(query))).toHaveLength(1);
    expect(prepares.mock.calls.filter(([query]) => /FROM quote_revision_approvals WHERE quote_id/i.test(query))).toHaveLength(1);
    prepares.mockRestore();
    const current = await getQuoteDetail(quoteId, { currentOnly: true });
    expect(all.revisions).toHaveLength(40);
    expect(current.revisions).toHaveLength(1);
    expect(current.events).toHaveLength(0);
    expect(current.currentRevision).toEqual(all.currentRevision);
    expect(JSON.stringify(current).length).toBeLessThan(JSON.stringify(all).length / 10);
    expect((await loadQuoteConfirmation(quoteId)).itemsEdited).toBe(false);
  });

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
    expect(doc.content.clauses.payment).toBe(loadContractTemplate().payment);
    // 采购订单两段表：年度订阅 + 定制化，逐行派生；金额与报价未税/含税口径对齐。
    expect(doc.purchaseOrder.annualLines.length + doc.purchaseOrder.customLines.length).toBeGreaterThan(0);
    const poExcluding = doc.purchaseOrder.annualTotals.excludingTaxText + doc.purchaseOrder.customTotals.excludingTaxText;
    expect(poExcluding.length).toBeGreaterThan(0);
    expect(doc.acceptance.contractNo).toBe(result.contractNo);
    expect(doc.acceptance.resultText).toBeTruthy();
  });

  it("非负责人不能编辑；负责人可以编辑正文", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    insertUser(3, "user", "other");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const doc = await getQuoteContract(OWNER, contractId);
    // 未挂项目的合同继承报价：登录用户可读，但改稿仍只属于负责人/管理员。
    const otherView = await getQuoteContract(OTHER, contractId);
    expect(otherView.content).toBeTruthy();
    await expect(
      saveContractDraft(OTHER, { contractId, content: doc.content }),
    ).rejects.toThrow(/只有报价负责人或管理员/);
    const saved = await saveContractDraft(OWNER, {
      contractId,
      content: { ...doc.content, clauses: { ...doc.content.clauses, confidentialityCompliance: "双方对商业秘密保密 5 年。" } },
    });
    expect(saved.savedAt).toBeTruthy();
    const reread = await getQuoteContract(OWNER, contractId);
    expect(reread.content.clauses.confidentialityCompliance).toBe("双方对商业秘密保密 5 年。");
  });

  it("授予合同定稿权后，非负责人可定稿但不能改稿", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    insertUser(3, "user", "approver");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const ownerDoc = await getQuoteContract(OWNER, contractId);
    db.insert(schema.userPermissions).values({ userId: OTHER.id, permission: "contract:finalize", grantedBy: OWNER.id }).run();

    const approverDoc = await getQuoteContract(OTHER, contractId);
    expect(approverDoc.abilities).toMatchObject({ canFinalize: true, canSign: true, canManage: false });
    await expect(saveContractDraft(OTHER, { contractId, content: ownerDoc.content }))
      .rejects.toThrow(/只有报价负责人或管理员/);
    await changeContractStatus(OTHER, { contractId, status: "finalized", editToken: ownerDoc.editToken });
    expect((await getQuoteContract(OWNER, contractId)).status).toBe("finalized");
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

  it("旧版 7 字段正文按语义迁移到 11 章，不丢已编辑条款", async () => {
    insertUser(1, "admin", "admin");
    insertUser(2, "user", "owner");
    const quoteId = insertQuote();
    const { contractId } = await createContractFromQuote(OWNER, { quoteId });
    const legacy = {
      background: "旧版项目背景",
      template: {
        paymentTerms: "旧付款条款", deliveryAcceptance: "旧验收条款", intellectualProperty: "旧知识产权条款",
        confidentiality: "旧保密条款", warranty: "旧质保条款", liability: "旧违约条款", disputeResolution: "旧争议条款",
      },
    };
    db.update(quoteContracts).set({ contentJson: legacy as unknown as ContractContent }).where(eq(quoteContracts.id, contractId)).run();
    const doc = await getQuoteContract(OWNER, contractId);
    expect(doc.content.background).toBe("旧版项目背景");
    expect(doc.content.clauses.payment).toBe("旧付款条款");
    expect(doc.content.clauses.acceptance).toBe("旧验收条款");
    expect(doc.content.clauses.intellectualProperty).toBe("旧知识产权条款");
    expect(doc.content.clauses.otherTerms).toContain("旧质保条款");
    expect(doc.content.meta.copies).toBe("肆");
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
    const all = await listContracts(OWNER, { limit: 30 });
    expect(all.items.length).toBeGreaterThanOrEqual(1);
    const item = all.items.find(entry => entry.id === contractId)!;
    expect(item.ownerName).toBe("owner");
    expect(item.totalText).toMatch(/^¥/);
    expect(item.statusLabel).toBe("草稿");
    const voidOnly = await listContracts(OWNER, { status: "void", limit: 30 });
    expect(voidOnly.items.length).toBe(0);
    const searchHit = await listContracts(OWNER, { search: "某某", limit: 30 });
    expect(searchHit.items.length).toBe(1);
  });
});
