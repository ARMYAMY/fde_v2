import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

const embedQuery = vi.hoisted(() => vi.fn());
const rerankDocuments = vi.hoisted(() => vi.fn());
const chatJson = vi.hoisted(() => vi.fn());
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
vi.mock("../lib/llm", () => ({ chatJson, chatText, LlmError: errors.LlmError }));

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
import {
  draftWithKb,
  estimateWithKb,
  reviewQuoteRules,
  reviewQuoteWithKb,
  INTERNAL_TERMS,
} from "./openjiuwenKbActions";
import { renderQuoteRevisionSnapshot } from "./openjiuwenKbSanitizer";
import { computeBuilderQuote, DEFAULT_TAX_CONFIG, type BuilderItem } from "@contracts/builder";

const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteContractSchema(sqlite);
  migrateOpenjiuwenKb(sqlite);
}, 60_000);

const VEC = [1, 0, 0, 0, 0, 0, 0, 0];

/** 写入一份知识库快照（模拟层① worker 已跑过）。 */
function seedDoc(input: { quoteId: number; title: string; customerName: string; customerGroupId: number | null; status: string; totalCents: number }) {
  const quoteNo = `SZKT-20261118-${String(input.quoteId).padStart(4, "0")}`;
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
      updatedAt: new Date("2026-11-15T00:00:00Z"),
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
          { key: "l1", label: "平台年费", category: "service", quantity: 1, unitPrice: 1000, amountCents: input.totalCents, informational: false, explanation: "含一年维护", internalExplanation: "内部成本 8 万", ruleRef: "edition.standard" },
        ],
        totals: {
          recurringGrossCents: input.totalCents, oneTimeGrossCents: 0, subtotalCents: input.totalCents, termDiscountCents: 0,
          volumeDiscountCents: 0, manualDiscountCents: 0, discountCents: 0, taxCents: 0, totalCents: input.totalCents, currency: "CNY",
        },
        projectSummary: { laborCents: 8_000_000, internalCostCents: 8_000_000, marginCents: 1, marginPercent: 60, belowMarginFloor: false, expenseCents: 0, overheadCents: 0, missingCostRates: false, surchargeCents: 0, rebateCents: 0, redlineBreaches: [] },
        flags: { requiresApproval: false, costUnknown: false, approvalThresholdPercent: 10, maxManualDiscountPercent: 30, requiresApprovalFromDiscount: false, belowRedline: false, redlineBreaches: [] },
        warnings: [],
      } as never,
      totalCents: input.totalCents,
      contentHash: `hash-${input.quoteId}`,
      createdAt: new Date("2026-11-15T00:00:00Z"),
    },
  });
  upsertDoc({ snapshot, chunks: [snapshot.body], vectors: [VEC], embeddingModel: "qwen3.7-text-embedding" });
  return snapshot;
}

beforeEach(() => {
  sqlite.exec("SAVEPOINT oj_kb_actions");
  embedQuery.mockReset();
  rerankDocuments.mockReset();
  chatJson.mockReset();
  chatText.mockReset();
});

afterEach(() => {
  sqlite.exec("ROLLBACK TO oj_kb_actions; RELEASE oj_kb_actions");
});

afterAll(() => sqlite.close());

const GATE_CLEAN: { requiresApproval: boolean; costUnknown: boolean; belowMarginFloor: boolean; reasons: string[]; approved: boolean; canExport: boolean } = {
  requiresApproval: false, costUnknown: false, belowMarginFloor: false, reasons: [], approved: false, canExport: true,
};

function joined(messages: Array<{ role: string; content: string }>): string {
  return messages.map(message => message.content).join("\n");
}

describe("AI 起草（层③）", () => {
  it("基于知识库历史生成结构化草稿，上下文脱敏且输出经内部术语过滤", async () => {
    seedDoc({ quoteId: 60, title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "accepted", totalCents: 35_000_000 });
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    rerankDocuments.mockResolvedValue([{ index: 0, score: 0.9 }]);
    chatJson.mockImplementation(async (messages: Array<{ role: string; content: string }>) => {
      const context = joined(messages);
      expect(context).not.toContain("某某银行股份有限公司");
      expect(context).not.toContain("SZKT-20261118");
      expect(context).toContain("客户-");
      return {
        title: "智能客服平台报价草稿",
        summary: "参考同类项目建议按定制+培训组合报价",
        items: [
          { kind: "custom", name: "对话流程定制", note: "参考 [1] 同类项目的模块拆分", roleId: "architect", days: 12, headcount: 0, months: 0, evidence: ["客户需要智能客服"] },
          { kind: "training", name: "操作培训", note: "同类项目均含一次培训（内部口径：成本 3 万）", roleId: "trainer", days: 2, headcount: 0, months: 0, evidence: ["培训"] },
        ],
        assumptions: ["工作量参考同类项目"],
        questions: ["席位数量待确认"],
        historicalPatterns: ["同类项目落在 30–60 万档"],
      };
    });

    const result = await draftWithKb({
      requirement: "客户需要一个智能客服平台，含对话流程定制和培训",
      customerName: "某某银行股份有限公司",
      customerGroupId: 42,
      catalogRoles: [{ id: "architect", name: "架构师" }, { id: "trainer", name: "培训讲师" }],
      userId: 1,
    });

    expect(result.source).toBe("kb");
    expect(result.proposal.items).toHaveLength(2);
    expect(result.proposal.items[0]!.suggestedDays).toBe(12);
    expect(result.proposal.items[1]!.suggestedDays).toBe(2);
    // 输出兜底：内部术语被替换（不编造成本口径）。
    expect(result.proposal.items[1]!.note).not.toContain("成本");
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0]!.quoteNo).toMatch(/^SZKT-/);
    expect(chatJson).toHaveBeenCalledTimes(1);
  });

  it("新客户（无同客户历史）回落全团队知识库，仍能产出带溯源草稿", async () => {
    seedDoc({ quoteId: 61, title: "券商知识库问答系统交付", customerName: "券商客户", customerGroupId: 7, status: "sent", totalCents: 45_000_000 });
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    rerankDocuments.mockResolvedValue([{ index: 0, score: 0.8 }]);
    chatJson.mockResolvedValue({
      title: "智能客服平台报价草稿",
      summary: "参考同类项目",
      items: [{ kind: "custom", name: "对话流程定制", note: "参考历史拆分", roleId: "architect", days: 10, headcount: 0, months: 0, evidence: ["客户需要智能客服"] }],
      assumptions: [],
      questions: [],
      historicalPatterns: ["同类项目落在 30–60 万档"],
    });

    const result = await draftWithKb({
      requirement: "客户需要一个智能客服平台",
      customerName: "全新客户",
      catalogRoles: [{ id: "architect", name: "架构师" }],
      userId: 1,
    });
    expect(result.source).toBe("kb");
    expect(result.citations.length).toBeGreaterThanOrEqual(1);
    expect(result.citations[0]!.quoteNo).toMatch(/^SZKT-/);
  });

  it("知识库为空时返回明确提示，不编造草稿、不调模型", async () => {
    const result = await draftWithKb({ requirement: "客户需要一个智能客服平台", catalogRoles: [], userId: 1 });
    expect(result.source).toBe("empty");
    expect(result.proposal.items).toHaveLength(0);
    expect(result.proposal.summary).toContain("知识库");
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("模型失败抛 LlmError（路由层给明确提示，不静默编造）", async () => {
    seedDoc({ quoteId: 62, title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "accepted", totalCents: 35_000_000 });
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    const { LlmError } = await import("../lib/llm");
    chatJson.mockRejectedValue(new LlmError("provider 503", "provider"));
    await expect(
      draftWithKb({ requirement: "客户需要一个智能客服平台", customerName: "某某银行股份有限公司", customerGroupId: 42, catalogRoles: [], userId: 1 })
    ).rejects.toThrow(/503|provider/iu);
  });
});

describe("AI 审查（层③）", () => {
  const snapshotOf = (overrides: Record<string, unknown> = {}) => ({
    quote: {
      title: "智能客服平台报价",
      customerName: "某某银行股份有限公司",
      status: "sent",
      totalCents: 35_000_000,
      presentationJson: { paymentTerms: "预付 50%", contactName: "张三", contactEmail: "z@b.com", contactPhone: "13800138000" },
    },
    breakdown: null,
    approvalGate: { ...GATE_CLEAN },
    contract: null,
    ...overrides,
  });

  it("规则检查：跌破红线/折扣超阈值/成本未知/缺付款条件/合同占位符各自成 finding", () => {
    const findings = reviewQuoteRules(
      snapshotOf({
        approvalGate: { requiresApproval: true, costUnknown: true, belowMarginFloor: true, reasons: ["below_redline", "discount", "cost_unknown"], approved: false, canExport: false },
        quote: {
          title: "智能客服平台报价", customerName: "某某银行", status: "pending_approval", totalCents: 35_000_000,
          presentationJson: { contactName: "张三", contactPhone: "13800138000", contactEmail: "z@b.com" },
        },
        contract: { status: "draft", clauses: { confidentiality: "________", liability: "违约责任：以双方协商为准，具体金额待补充。" } },
      }) as never
    );
    const areas = findings.map(finding => finding.area);
    expect(areas).toContain("redline");
    expect(findings.find(finding => finding.area === "redline" && finding.severity === "blocker")?.message).toContain("红线");
    expect(areas).toContain("completeness");
    expect(areas).toContain("contract");
    // 规则消息不含纯内部口径词；「毛利/红线」是对客审批结论，允许出现。
    const internalOnly = INTERNAL_TERMS.filter(term => !["毛利", "红线", "利润"].includes(term));
    for (const finding of findings) {
      for (const term of internalOnly) expect(finding.message).not.toContain(term);
    }
  });

  it("审查主链路：规则 + AI 归纳，AI 上下文脱敏、总结经内部术语过滤、引用带溯源", async () => {
    seedDoc({ quoteId: 63, title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "accepted", totalCents: 35_000_000 });
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    rerankDocuments.mockResolvedValue([{ index: 0, score: 0.8 }]);
    chatText.mockImplementation(async (messages: Array<{ role: string; content: string }>) => {
      const context = joined(messages);
      expect(context).not.toContain("某某银行股份有限公司");
      expect(context).toContain("规则检查结论");
      return "总体可以推进：毛利健康 [1]，注意补充付款条件（内部成本约 8 万）。";
    });

    const result = await reviewQuoteWithKb({
      quoteId: 70,
      userId: 1,
      snapshot: {
        quote: { title: "智能客服平台报价", customerName: "某某银行股份有限公司", status: "sent", totalCents: 35_000_000, presentationJson: null },
        breakdown: null,
        approvalGate: { ...GATE_CLEAN },
        contract: null,
      },
    });

    expect(result.source).toBe("rule+ai");
    expect(result.summary).not.toContain("成本");
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.citations.length).toBe(1);
    expect(result.citations[0]!.quoteNo).toMatch(/^SZKT-/);
  });

  it("AI 降级：模型失败回纯规则结论（source=rule），不把上游错误透给用户", async () => {
    seedDoc({ quoteId: 64, title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "sent", totalCents: 35_000_000 });
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    rerankDocuments.mockResolvedValue([{ index: 0, score: 0.8 }]);
    const { LlmError } = await import("../lib/llm");
    chatText.mockRejectedValue(new LlmError("上游 503", "provider"));

    const result = await reviewQuoteWithKb({
      quoteId: 70,
      userId: 1,
      snapshot: {
        quote: { title: "报价", customerName: "客户A", status: "draft", totalCents: 0, presentationJson: null },
        breakdown: null,
        approvalGate: { requiresApproval: false, costUnknown: true, belowMarginFloor: false, reasons: ["cost_unknown"], approved: false, canExport: false },
        contract: null,
      },
    });
    expect(result.source).toBe("rule");
    expect(result.degraded).toBe("ai");
    expect(result.summary).toContain("规则");
    expect(result.summary).not.toContain("503");
  });

  it("知识库关闭时按需归纳规则，跳过向量检索", async () => {
    chatText.mockResolvedValue("补齐付款条件后再核对。");
    const result = await reviewQuoteWithKb({
      quoteId: 70,
      userId: 1,
      includeHistory: false,
      snapshot: snapshotOf(),
    });
    expect(result.summary).toBe("补齐付款条件后再核对。");
    expect(result.source).toBe("rule+ai");
    expect(result.citations).toEqual([]);
    expect(embedQuery).not.toHaveBeenCalled();
    expect(rerankDocuments).not.toHaveBeenCalled();
  });
});

describe("AI 试算（层③）", () => {
  const items: BuilderItem[] = [
    { id: "i1", kind: "custom", name: "定制开发", note: "主要功能", roleId: "r1", taxCategory: "service_6", days: 10, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null },
    { id: "i2", kind: "training", name: "操作培训", note: "一次", roleId: "r2", taxCategory: "service_6", days: 2, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null },
  ];
  const roles = [
    { id: "r1", name: "工程师", costPerDay: 2_000, pricePerDay: 4_000 },
    { id: "r2", name: "讲师", costPerDay: 1_500, pricePerDay: 3_000 },
  ];

  it("金额全部来自确定性公式：结果与 computeBuilderQuote 一致，AI 只写汇总", async () => {
    seedDoc({ quoteId: 65, title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "sent", totalCents: 35_000_000 });
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    chatText.mockResolvedValue("含税总价 ¥41,620（10 万以下档）；服务 6% 税目构成，无折扣 [1]。");

    const result = await estimateWithKb({ items, roles, discountPct: 100, taxConfig: DEFAULT_TAX_CONFIG, userId: 1 });

    const expected = computeBuilderQuote(items, roles as never, 100, DEFAULT_TAX_CONFIG);
    expect(result.computation.grandTotal).toBeCloseTo(expected.grandTotal, 6);
    expect(result.computation.netRevenue).toBeCloseTo(expected.netRevenue, 6);
    expect(result.computation.totalTax).toBeCloseTo(expected.totalTax, 6);
    expect(result.computation.amountBandLabel).toBe("10 万以下");
    expect(result.computation.lines).toHaveLength(2);
    expect(result.narrative).toContain("[1]");
    expect(result.citations).toHaveLength(1);
    // 传给模型的用户消息里只有汇总口径，不含成本/毛利字段名。
    const userMessage = (chatText.mock.calls[0]![0] as Array<{ role: string; content: string }>).find(m => m.role === "user")!;
    expect(userMessage.content).not.toContain("marginPct");
    expect(userMessage.content).not.toContain("costCents");
    expect(userMessage.content).toContain("含税总价");
  });

  it("AI 汇总失败仍返回确定性计价结果（narrative 空，降级不丢数）", async () => {
    seedDoc({ quoteId: 66, title: "智能客服平台年费报价", customerName: "某某银行股份有限公司", customerGroupId: 42, status: "sent", totalCents: 35_000_000 });
    const { LlmError } = await import("../lib/llm");
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    chatText.mockRejectedValue(new LlmError("超时", "provider"));
    const result = await estimateWithKb({ items, roles, discountPct: 100, taxConfig: DEFAULT_TAX_CONFIG, userId: 1 });
    expect(result.computation.grandTotal).toBeGreaterThan(0);
    expect(result.narrative ?? null).toBeFalsy();
    expect(result.degraded).toBe("ai");
  });

  it("试算说明经内部术语过滤", async () => {
    embedQuery.mockResolvedValue({ vector: VEC, model: "qwen3.7-text-embedding", dim: 8 });
    chatText.mockResolvedValue("总价 41,620 元，毛利率 61%（红线 35% 之上）。");
    const result = await estimateWithKb({ items, roles, discountPct: 100, taxConfig: DEFAULT_TAX_CONFIG, userId: 1 });
    expect(result.narrative).not.toContain("毛利率");
    expect(result.narrative).not.toContain("红线");
  });
});
