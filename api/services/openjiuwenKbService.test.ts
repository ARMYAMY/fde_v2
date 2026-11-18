import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

const embedQuery = vi.hoisted(() => vi.fn());
const rerankDocuments = vi.hoisted(() => vi.fn());
const chatText = vi.hoisted(() => vi.fn());

const errors = vi.hoisted(() => {
  class RetrievalError extends Error {
    readonly kind: string;
    constructor(message: string, kind = "provider") {
      super(message);
      this.kind = kind;
    }
  }
  class LlmError extends Error {
    readonly kind: string;
    constructor(message: string, kind = "provider") {
      super(message);
      this.kind = kind;
    }
  }
  return { RetrievalError, LlmError };
});
const { RetrievalError, LlmError } = errors;

vi.mock("../integrations/sensetimeRetrieval", () => ({
  embedQuery,
  rerankDocuments,
  RetrievalError: errors.RetrievalError,
  cosineSimilarity: (a: number[], b: number[], normA?: number, normB?: number) => {
    const length = Math.min(a.length, b.length);
    let dot = 0;
    for (let index = 0; index < length; index++) dot += a[index]! * b[index]!;
    const na = normA ?? Math.sqrt(a.reduce((sum, value) => sum + value * value, 0));
    const nb = normB ?? Math.sqrt(b.reduce((sum, value) => sum + value * value, 0));
    return !na || !nb ? 0 : dot / (na * nb);
  },
}));
vi.mock("../lib/llm", () => ({ chatText, LlmError: errors.LlmError }));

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
import { upsertDoc } from "./openjiuwenKbStore";
import { askKnowledge, clearRecallCache, recallForQuote } from "./openjiuwenKbService";
import { renderQuoteRevisionSnapshot } from "./openjiuwenKbSanitizer";

const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteContractSchema(sqlite);
  migrateOpenjiuwenKb(sqlite);
}, 60_000);

beforeEach(() => {
  sqlite.exec("SAVEPOINT oj_kb_service");
  clearRecallCache();
  embedQuery.mockReset();
  rerankDocuments.mockReset();
  chatText.mockReset();
});

afterEach(() => {
  sqlite.exec("ROLLBACK TO oj_kb_service; RELEASE oj_kb_service");
});

afterAll(() => sqlite.close());

let seq = 0;
function ownerId() {
  seq++;
  return Number(
    sqlite
      .prepare("INSERT INTO users(username, password_hash, role, status) VALUES(?,?,?,?)")
      .run(`kb-svc-${seq}`, "fixture", "user", "approved").lastInsertRowid
  );
}

function createQuoteRow(input: { title: string; customerName: string; customerGroupId: number | null; status: string; totalCents: number }) {
  seq++;
  const quoteNo = `SZKT-20261117-${String(seq).padStart(4, "0")}`;
  const id = Number(
    sqlite
      .prepare(
        `INSERT INTO quotes(quote_no, title, customer_name, customer_group_id, owner_user_id, status, currency,
           current_revision_no, total_cents, created_by, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(quoteNo, input.title, input.customerName, input.customerGroupId, ownerId(), input.status, "CNY", 1, input.totalCents, 1, 1_784_000_000, 1_784_000_000)
      .lastInsertRowid
  );
  return { id, quoteNo };
}

/** 写入一份知识库快照（脱敏正文 + 假向量），模拟 worker 已跑过。 */
function seedDoc(input: {
  quoteId: number;
  status: string;
  title: string;
  customerName: string;
  customerGroupId: number | null;
  totalCents: number;
  vector: number[];
  occurredAt?: Date;
}) {
  const quoteNo = `SZKT-20261117-${String(input.quoteId).padStart(4, "0")}`;
  const snapshot = renderQuoteRevisionSnapshot({
    kind: "quote_revision",
    quote: {
      id: input.quoteId,
      quoteNo,
      title: input.title,
      customerName: input.customerName,
      customerGroupId: input.customerGroupId,
      status: input.status,
      currency: "CNY",
      presentationJson: null,
      updatedAt: input.occurredAt ?? new Date("2026-11-15T00:00:00Z"),
    },
    revision: {
      revisionNo: 1,
      changeNote: "首版",
      inputJson: { mode: "product", editionKey: "standard", seats: 20, termMonths: 12, addons: [], manualDiscountPercent: 0 } as never,
      breakdownJson: {
        pricingVersion: "quote-pricing-v2",
        mode: "product",
        priceBookVersion: 1,
        config: {},
        lines: [
          {
            key: "l1",
            label: "平台年费",
            category: "service",
            quantity: 1,
            unitPrice: 1000,
            amountCents: input.totalCents,
            informational: false,
            explanation: "含一年维护",
            internalExplanation: "内部成本 8 万",
            ruleRef: "edition.standard",
          },
        ],
        totals: {
          recurringGrossCents: input.totalCents,
          oneTimeGrossCents: 0,
          subtotalCents: input.totalCents,
          termDiscountCents: 0,
          volumeDiscountCents: 0,
          manualDiscountCents: 0,
          discountCents: 0,
          taxCents: 0,
          totalCents: input.totalCents,
          currency: "CNY",
        },
        projectSummary: { laborCents: 8_000_000, internalCostCents: 8_000_000, marginCents: 1, marginPercent: 60, belowMarginFloor: false, expenseCents: 0, overheadCents: 0, missingCostRates: false, surchargeCents: 0, rebateCents: 0, redlineBreaches: [] },
        flags: { requiresApproval: false, costUnknown: false, approvalThresholdPercent: 10, maxManualDiscountPercent: 30, requiresApprovalFromDiscount: false, belowRedline: false, redlineBreaches: [] },
        warnings: [],
      } as never,
      totalCents: input.totalCents,
      contentHash: `hash-${input.quoteId}`,
      createdAt: input.occurredAt ?? new Date("2026-11-15T00:00:00Z"),
    },
  });
  const chunks = [snapshot.body];
  upsertDoc({ snapshot, chunks, vectors: [input.vector], embeddingModel: "qwen3.7-text-embedding" });
  return snapshot.docKey;
}

const VEC_BANK = [1, 0, 0, 0, 0, 0, 0, 0];
const VEC_MFG = [0, 1, 0, 0, 0, 0, 0, 0];

describe("openJiuwen 知识库读取召回", () => {
  it("召回：同客户历史 + 全局相近配置 + 价位带聚合，排除当前单", async () => {
    const current = createQuoteRow({ title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "draft", totalCents: 24_000_000 });
    seedDoc({ quoteId: 42 + 0, status: "accepted", title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, totalCents: 35_000_000, vector: VEC_BANK, occurredAt: new Date("2026-10-01T00:00:00Z") });
    seedDoc({ quoteId: 43, status: "accepted", title: "某制造集团知识库报价", customerName: "某某制造集团", customerGroupId: 43, totalCents: 80_000_000, vector: VEC_MFG });

    embedQuery.mockResolvedValue({ vector: VEC_MFG, model: "qwen3.7-text-embedding", dim: 8 });
    rerankDocuments.mockResolvedValue([
      { index: 0, score: 0.9 },
    ]);

    const result = await recallForQuote({ quoteId: current.id, userId: 1, fresh: true });
    expect(result).not.toBeNull();
    const [bankDoc, mfgDoc] = [result!.history.length, result!.similar.length];
    expect(bankDoc).toBe(1);
    expect(result!.history[0]!.quoteNo).toMatch(/^SZKT-/);
    expect(result!.history[0]!.amountBandLabel).toBe("30–60 万");
    expect(result!.priceProfile).toMatchObject({ sampleCount: 1, acceptedCount: 1, rejectedCount: 0 });
    expect(result!.priceProfile!.minBandCents).toBe(30_000_000);
    // 全局相近配置命中另一个客户，且不含当前单与该客户历史（去重）。
    expect(mfgDoc).toBeGreaterThanOrEqual(1);
    expect(result!.similar.every(item => item.quoteId !== current.id)).toBe(true);
    expect(result!.similar.every(item => item.docKey !== result!.history[0]!.docKey)).toBe(true);
  });

  it("召回：向量服务不可用时降级为空/关键词，不抛错", async () => {
    const current = createQuoteRow({ title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "draft", totalCents: 24_000_000 });
    seedDoc({ quoteId: 50, status: "accepted", title: "某制造集团知识库报价", customerName: "某某制造集团", customerGroupId: 43, totalCents: 80_000_000, vector: VEC_MFG });
    embedQuery.mockRejectedValue(new RetrievalError("向量服务不可用"));

    const result = await recallForQuote({ quoteId: current.id, userId: 1, fresh: true });
    expect(result).not.toBeNull();
    expect(result!.degraded).toBe("embedding");
    // 关键词兜底能在“平台年费/知识库”上命中。
    expect(result!.similar.length).toBeGreaterThanOrEqual(1);
  });

  it("问答：基于脱敏资料作答并带引用，上下文不含真实客户名/联系方式", async () => {
    const current = createQuoteRow({ title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "sent", totalCents: 24_000_000 });
    seedDoc({ quoteId: 60, status: "accepted", title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, totalCents: 35_000_000, vector: VEC_BANK });
    embedQuery.mockResolvedValue({ vector: VEC_BANK, model: "qwen3.7-text-embedding", dim: 8 });
    rerankDocuments.mockResolvedValue([{ index: 0, score: 0.88 }]);
    chatText.mockImplementation(async (messages: Array<{ role: string; content: string }>) => {
      const joined = messages.map(message => message.content).join("\n");
      expect(joined).not.toContain("某某银行股份有限公司");
      expect(joined).toContain("客户-");
      return "这个客户上一次成交在 30–60 万区间 [1]。";
    });

    const result = await askKnowledge({ question: "这个客户上次成交在什么价位？", quoteId: current.id, userId: 1 });
    expect(result.source).toBe("kb");
    expect(result.citations).toHaveLength(1);
    expect(result.answer).toContain("[1]");
    expect(result.citations[0]!.customerName).toBe("某某银行股份有限公司");
    expect(chatText).toHaveBeenCalledTimes(1);
  });

  it("问答：模型不可用降级为仅检索要点（不暴露上游错误）", async () => {
    const current = createQuoteRow({ title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "sent", totalCents: 24_000_000 });
    seedDoc({ quoteId: 70, status: "rejected", title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, totalCents: 12_000_000, vector: VEC_BANK });
    embedQuery.mockResolvedValue({ vector: VEC_BANK, model: "qwen3.7-text-embedding", dim: 8 });
    chatText.mockRejectedValue(new LlmError("上游 503"));

    const result = await askKnowledge({ question: "上次为什么丢单？", quoteId: current.id, userId: 1 });
    expect(result.source).toBe("retrieval");
    expect(result.degraded).toBe("llm");
    expect(result.answer).toContain("检索");
    expect(result.answer).not.toContain("上游 503");
    expect(result.citations).toHaveLength(1);
  });

  it("问答：知识库为空时给明确提示，不编造答案", async () => {
    const result = await askKnowledge({ question: "历史报价都在什么价位？", userId: 1 });
    expect(result.citations).toHaveLength(0);
    expect(result.source).toBe("retrieval");
    expect(result.answer).toContain("知识库");
    expect(chatText).not.toHaveBeenCalled();
  });
});
