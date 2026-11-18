import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

const embedTexts = vi.hoisted(() => vi.fn());
vi.mock("../integrations/sensetimeRetrieval", () => ({
  embedTexts,
  RetrievalError: class RetrievalError extends Error {
    readonly kind = "provider";
  },
}));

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

import { getSqliteClient } from "../queries/connection";
import { migrateQuoteContractSchema } from "./quoteContractSchema";
import { migrateOpenjiuwenKb } from "../../db/openjiuwen-kb-schema";
import { CONTRACT_WATERMARK, QUOTE_EVENT_WATERMARK, runOpenjiuwenKbSync } from "./openjiuwenKbSync";
import { clearRecallCache } from "./openjiuwenKbService";
import { getDocByKey, getSyncState, listCustomerDocs, kbStats } from "./openjiuwenKbStore";

const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteContractSchema(sqlite);
  migrateOpenjiuwenKb(sqlite);
}, 60_000);

beforeEach(() => {
  sqlite.exec("SAVEPOINT oj_kb_sync");
  clearRecallCache();
  embedTexts.mockReset();
  embedTexts.mockImplementation(async (texts: string[]) => ({
    vectors: texts.map((text: string, index: number) => Array.from({ length: 8 }, () => (index === 0 ? 0.5 : 0.25) + text.length / 10_000)),
    model: "qwen3.7-text-embedding",
    dim: 8,
  }));
});

afterEach(() => {
  sqlite.exec("ROLLBACK TO oj_kb_sync; RELEASE oj_kb_sync");
});

afterAll(() => sqlite.close());

let sequence = 0;

function createUser() {
  sequence++;
  const id = sqlite
    .prepare("INSERT INTO users(username, password_hash, display_name, role, status) VALUES(?,?,?,?,?)")
    .run(`kb-user-${sequence}`, "fixture", `kb-user-${sequence}`, "user", "approved").lastInsertRowid;
  return Number(id);
}

function createPriceBook() {
  const id = sqlite
    .prepare(
      "INSERT INTO quote_price_books(name, version, status, currency, rules_json, content_hash, created_by) VALUES(?,?,?,?,?,?,?)"
    )
    .run("标准价目表", 1, "active", "CNY", "{}", "rules-hash", createUser()).lastInsertRowid;
  return Number(id);
}

type QuoteFixture = {
  quoteId: number;
  revisionNo: number;
  quoteNo: string;
  revisionNoColumn: number;
};

const BREAKDOWN = {
  pricingVersion: "quote-pricing-v2",
  mode: "product",
  priceBookVersion: 1,
  config: { mode: "product", editionKey: "standard", seats: 20, termMonths: 12 },
  lines: [
    {
      key: "line-1",
      label: "平台年费",
      category: "service",
      quantity: 1,
      unitPrice: 20_000_000,
      amountCents: 20_000_000,
      informational: false,
      explanation: "对客说明：含一年维护",
      internalExplanation: "内部成本 8 万，毛利率 60%",
      ruleRef: "edition.standard",
    },
  ],
  totals: {
    recurringGrossCents: 20_000_000,
    oneTimeGrossCents: 0,
    subtotalCents: 20_000_000,
    termDiscountCents: 0,
    volumeDiscountCents: 0,
    manualDiscountCents: 0,
    discountCents: 0,
    taxCents: 0,
    totalCents: 20_000_000,
    currency: "CNY",
  },
  projectSummary: {
    laborCents: 8_000_000,
    expenseCents: 0,
    overheadCents: 0,
    internalCostCents: 8_000_000,
    missingCostRates: false,
    surchargeCents: 0,
    rebateCents: 0,
    marginCents: 12_000_000,
    marginPercent: 60,
    belowMarginFloor: false,
    redlineBreaches: [],
  },
  flags: {
    requiresApproval: false,
    costUnknown: false,
    approvalThresholdPercent: 10,
    maxManualDiscountPercent: 30,
    requiresApprovalFromDiscount: false,
    belowRedline: false,
    redlineBreaches: [],
  },
  warnings: [],
};

function createQuote(input: { status?: string; customerName?: string; customerGroupId?: number | null; deleted?: boolean } = {}): QuoteFixture {
  const owner = createUser();
  const priceBookId = createPriceBook();
  const quoteNo = `SZKT-20261116-${String(++sequence).padStart(4, "0")}`;
  const quoteId = Number(
    sqlite
      .prepare(
        `INSERT INTO quotes(quote_no, title, customer_name, customer_group_id, owner_user_id, status, currency,
           presentation_json, current_revision_no, total_cents, created_by, created_at, updated_at, deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        quoteNo,
        "智能客服平台年费报价",
        input.customerName ?? "某某银行股份有限公司",
        input.customerGroupId ?? null,
        owner,
        input.status ?? "sent",
        "CNY",
        JSON.stringify({ contactName: "张三", contactPhone: "13800138000", contactEmail: "zhangsan@bank.com", paymentTerms: "预付 50%" }),
        1,
        20_000_000,
        owner,
        1_784_000_000,
        1_784_000_000,
        input.deleted ? 1_784_100_000 : null
      ).lastInsertRowid
  );
  sqlite
    .prepare(
      `INSERT INTO quote_revisions(quote_id, revision_no, price_book_id, price_book_version, price_book_hash, pricing_version,
         input_json, breakdown_json, subtotal_cents, discount_cents, tax_cents, total_cents, content_hash, change_note, created_by, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      quoteId,
      1,
      priceBookId,
      1,
      "rules-hash",
      "quote-pricing-v2",
      JSON.stringify({ mode: "product", editionKey: "standard", seats: 20, termMonths: 12, addons: [], manualDiscountPercent: 0 }),
      JSON.stringify(BREAKDOWN),
      20_000_000,
      0,
      0,
      20_000_000,
      "rev-hash-1",
      "首版报价",
      owner,
      1_784_000_000
    );
  return { quoteId, revisionNo: 1, quoteNo, revisionNoColumn: 1 };
}

function addStatusEvent(quoteId: number, to: string, approvedByAdmin?: string) {
  const metadata = JSON.stringify({ from: "draft", to, ...(approvedByAdmin ? { approvedByAdmin } : {}), totalCents: 20_000_000 });
  const id = sqlite
    .prepare("INSERT INTO quote_events(quote_id, revision_no, event_type, summary, metadata_json, created_at) VALUES(?,?,?,?,?,?)")
    .run(quoteId, 1, "status_changed", `状态下调 ${to}`, metadata, 1_784_000_000).lastInsertRowid;
  return Number(id);
}

function addEventFor(quoteId: number, eventType: string) {
  return Number(
    sqlite
      .prepare("INSERT INTO quote_events(quote_id, revision_no, event_type, summary, metadata_json, created_at) VALUES(?,?,?,?,?,?)")
      .run(quoteId, 1, eventType, eventType, null, 1_784_000_000).lastInsertRowid
  );
}

function createContract(quote: QuoteFixture, status: string) {
  const id = Number(
    sqlite
      .prepare(
        `INSERT INTO quote_contracts(contract_no, quote_id, quote_no, revision_no, title, customer_name, customer_group_id,
           status, status_note, content_json, created_by, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        `CT-20261116-${String(++sequence).padStart(4, "0")}-${status}`,
        quote.quoteId,
        quote.quoteNo,
        1,
        "智能客服平台年服合同",
        "某某银行股份有限公司",
        null,
        status,
        "内部备注：客户已盖章",
        JSON.stringify({ background: "对客背景", clauses: { confidentiality: "法务条款全文", liability: "违约条款全文" }, meta: {}, acceptance: {} }),
        createUser(),
        1_784_000_000,
        1_784_000_000
      ).lastInsertRowid
  );
  return id;
}

describe("openJiuwen 知识库同步 worker", () => {
  it("首轮回填关键状态报价，写入脱敏快照与向量；事件水位推进", async () => {
    const quote = createQuote();
    addStatusEvent(quote.quoteId, "sent", "admin");
    addEventFor(quote.quoteId, "revised");

    const result = await runOpenjiuwenKbSync({ batch: 10 });
    expect(result.failed).toBe(0);
    expect(result.synced).toBeGreaterThanOrEqual(1);

    const doc = getDocByKey(`quote_revision:${quote.quoteId}:1`);
    expect(doc).not.toBeNull();
    expect(doc!.body).toContain("已发送");
    expect(doc!.body).toContain("10–30 万");
    expect(doc!.body).not.toContain("内部成本");
    expect(doc!.body).not.toContain("13800138000");
    expect(doc!.body).not.toContain(quote.quoteNo);
    expect(doc!.chunkCount).toBeGreaterThan(0);
    // 内部库仍保留真实客户与单号，供过滤/展示。
    expect(doc!.customerName).toBe("某某银行股份有限公司");
    expect(doc!.quoteNo).toBe(quote.quoteNo);
    expect(embedTexts).toHaveBeenCalledTimes(1);

    const watermark = getSyncState(QUOTE_EVENT_WATERMARK);
    const maxEvent = sqlite.prepare("SELECT MAX(id) AS id FROM quote_events").get() as { id: number };
    expect(watermark).toBe(String(maxEvent.id));
  });

  it("同内容重跑幂等：不再调用向量接口，任务标记 synced", async () => {
    const quote = createQuote();
    addStatusEvent(quote.quoteId, "accepted");
    await runOpenjiuwenKbSync({ batch: 10 });
    expect(embedTexts).toHaveBeenCalledTimes(1);

    // 同一修订再来一个状态事件 → 文档键相同、内容哈希相同 → 跳过向量调用。
    addStatusEvent(quote.quoteId, "archived");
    await runOpenjiuwenKbSync({ batch: 10 });
    expect(embedTexts).toHaveBeenCalledTimes(1);

    const stats = kbStats();
    expect(stats.docs).toBe(1);
    const job = sqlite.prepare("SELECT status FROM openjiuwen_kb_sync_jobs WHERE job_key = ?").get(`quote_revision:${quote.quoteId}:1`) as { status: string };
    expect(job.status).toBe("synced");
  });

  it("向量失败进失败态并带退避时间与错误摘要，重试成功后回到 synced", async () => {
    const quote = createQuote();
    addStatusEvent(quote.quoteId, "sent", "admin");
    embedTexts.mockRejectedValueOnce(new Error("商汤 5xx: upstream failure"));

    const first = await runOpenjiuwenKbSync({ batch: 10 });
    expect(first.failed).toBe(1);
    const job = sqlite
      .prepare("SELECT status, attempts, last_error AS lastError, next_attempt_at_ms AS nextAttemptAtMs FROM openjiuwen_kb_sync_jobs WHERE job_key = ?")
      .get(`quote_revision:${quote.quoteId}:1`) as { status: string; attempts: number; lastError: string; nextAttemptAtMs: number };
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(1);
    expect(job.lastError).toContain("upstream failure");
    expect(job.nextAttemptAtMs).toBeGreaterThan(Date.now());

    // 退避到期前不再领取；到期后重试成功。
    const second = await runOpenjiuwenKbSync({ batch: 10 });
    expect(second.failed).toBe(0);
    sqlite.prepare("UPDATE openjiuwen_kb_sync_jobs SET next_attempt_at_ms = 0 WHERE job_key = ?").run(`quote_revision:${quote.quoteId}:1`);
    const third = await runOpenjiuwenKbSync({ batch: 10 });
    expect(third.synced).toBe(1);
    expect(getDocByKey(`quote_revision:${quote.quoteId}:1`)).not.toBeNull();
  });

  it("报价进回收站后删除其知识库快照，不再参与检索", async () => {
    const quote = createQuote({ status: "accepted" });
    addStatusEvent(quote.quoteId, "accepted");
    await runOpenjiuwenKbSync({ batch: 10 });
    expect(getDocByKey(`quote_revision:${quote.quoteId}:1`)).not.toBeNull();

    sqlite.prepare("UPDATE quotes SET deleted_at = ? WHERE id = ?").run(1_784_200_000, quote.quoteId);
    addEventFor(quote.quoteId, "deleted");
    await runOpenjiuwenKbSync({ batch: 10 });
    expect(getDocByKey(`quote_revision:${quote.quoteId}:1`)).toBeNull();
    expect(kbStats().docs).toBe(0);
  });

  it("合同 finalized/signed 走 updated_at 水位补齐，且不含法务条款与金额", async () => {
    const quote = createQuote({ status: "accepted" });
    const contractId = createContract(quote, "signed");

    const result = await runOpenjiuwenKbSync({ batch: 10 });
    expect(result.failed).toBe(0);
    const doc = getDocByKey(`quote_contract:${contractId}`);
    expect(doc).not.toBeNull();
    expect(doc!.body).toContain("已签署");
    expect(doc!.body).not.toContain("法务条款全文");
    expect(doc!.body).not.toContain("违约条款全文");
    expect(doc!.body).not.toContain("20,000,000");
    expect(doc!.body).not.toContain("20000000");
    expect(doc!.amountBandLabel).toBe("10–30 万");
    expect(getSyncState(CONTRACT_WATERMARK)).toBe("1784000000");

    // 同一合同状态再次流转（void）→ 同键覆盖，最新状态可查。
    sqlite.prepare("UPDATE quote_contracts SET status = 'void', updated_at = ? WHERE id = ?").run(1_784_500_000, contractId);
    await runOpenjiuwenKbSync({ batch: 10 });
    expect(getDocByKey(`quote_contract:${contractId}`)!.status).toBe("void");
  });

  it("非关键状态（草稿/待审批）不沉淀，避免把未对客承诺的版本进知识库", async () => {
    const quote = createQuote({ status: "draft" });
    addStatusEvent(quote.quoteId, "pending_approval");
    const result = await runOpenjiuwenKbSync({ batch: 10 });
    expect(result.synced).toBe(0);
    expect(getDocByKey(`quote_revision:${quote.quoteId}:1`)).toBeNull();
  });

  it("报价软删后仍保留已签署合同快照（合同页 allowDeleted 仍可打开）", async () => {
    const quote = createQuote({ status: "accepted" });
    addStatusEvent(quote.quoteId, "accepted");
    const contractId = createContract(quote, "signed");
    await runOpenjiuwenKbSync({ batch: 10 });
    expect(getDocByKey(`quote_revision:${quote.quoteId}:1`)).not.toBeNull();
    expect(getDocByKey(`quote_contract:${contractId}`)).not.toBeNull();

    sqlite.prepare("UPDATE quotes SET deleted_at = ? WHERE id = ?").run(1_784_200_000, quote.quoteId);
    addEventFor(quote.quoteId, "deleted");
    const result = await runOpenjiuwenKbSync({ batch: 10 });
    expect(result.failed).toBe(0);
    expect(getDocByKey(`quote_revision:${quote.quoteId}:1`)).toBeNull();
    expect(getDocByKey(`quote_contract:${contractId}`)).not.toBeNull();
  });

  it("同一客户多单沉淀后可被客户维度召回", async () => {
    const quote = createQuote({ status: "accepted", customerGroupId: 42 });
    addStatusEvent(quote.quoteId, "accepted");
    await runOpenjiuwenKbSync({ batch: 10 });
    const docs = listCustomerDocs({ customerGroupId: 42 });
    expect(docs).toHaveLength(1);
    expect(docs[0]!.docKey).toBe(`quote_revision:${quote.quoteId}:1`);
  });
});
