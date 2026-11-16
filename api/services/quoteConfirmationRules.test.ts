import { describe, expect, it } from "vitest";
import { INTERNAL_TERMS, generateConfirmationItems, sanitizeCustomerText, type GeneratorInput } from "./quoteConfirmationRules";
import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";

const presentation: QuotePresentation = {
  validUntil: "2026-12-31",
  contactName: "张三",
  contactPhone: "13800000000",
  contactEmail: "zhang@example.com",
  paymentTerms: "预付 50%，验收后 50%",
  deliveryScope: "按报价明细交付",
  notes: "",
  showLineExplanations: false,
};

function breakdown(overrides: Partial<QuoteBreakdown> = {}): QuoteBreakdown {
  return {
    pricingVersion: "quote-pricing-v3",
    mode: "project",
    priceBookVersion: 1,
    config: {
      mode: "project",
      phases: [],
      expenses: [],
      taxMode: "inclusive",
      manualDiscountPercent: 0,
      mixedItems: [
        { id: "i1", kind: "custom", name: "大模型推理平台", note: "含 GPU 部署与企业微信推送", roleId: "fde_engineer", taxCategory: "service_6", days: 40, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null },
        { id: "i2", kind: "training", name: "管理员培训", note: "", roleId: "fde_engineer", taxCategory: "service_6", days: 2, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null },
      ],
    },
    lines: [],
    totals: {
      recurringGrossCents: 0, oneTimeGrossCents: 0, subtotalCents: 100000, termDiscountCents: 0,
      volumeDiscountCents: 0, manualDiscountCents: 0, discountCents: 0, taxCents: 6000, totalCents: 106000, currency: "CNY",
    },
    flags: { requiresApproval: false, approvalThresholdPercent: 10, maxManualDiscountPercent: 10, costUnknown: false, requiresApprovalFromDiscount: false, belowRedline: false, redlineBreaches: [] },
    warnings: [],
    ...overrides,
  } as unknown as QuoteBreakdown;
}

const input: GeneratorInput = {
  quote: { quoteNo: "QT20261116001", title: "某客户大模型平台项目", customerName: "某客户", status: "draft" },
  revision: { revisionNo: 3, breakdownJson: breakdown() },
  presentation,
  totalText: "¥1,060.00",
  priceModeLabel: "含税",
  validUntil: "2026-12-31",
  customerName: "某客户",
};

function joinedText(items: ReturnType<typeof generateConfirmationItems>): string {
  return items.map(item => `${item.topic}${item.question}${item.assumption}${item.placeholder ?? ""}`).join("\n");
}

describe("confirmation rules", () => {
  it("generates numbered items covering the documented topics for a project quote", () => {
    const items = generateConfirmationItems(input, presentation);
    const topics = items.map(item => item.topic);
    for (const expected of ["交付范围", "账号与权限", "性能、高可用与多环境", "交付周期与里程碑", "验收标准", "报价口径与有效期", "付款与开票", "合同主体与签署"]) {
      expect(topics, `缺少主题：${expected}`).toContain(expected);
    }
    expect(items.length).toBeGreaterThanOrEqual(8);
    for (const item of items) {
      expect(item.id).toMatch(/^ci-/);
      expect(item.question.trim().length).toBeGreaterThan(5);
      expect(["yes_no_note", "fill_blank"]).toContain(item.replyMode);
    }
  });

  it("adds scenario items when the quote mentions OCR / SSO / 企业微信 / GPU / 压测", () => {
    const text = joinedText(generateConfirmationItems(input, presentation));
    expect(text).toContain("扫描件");
    expect(text).toContain("企业微信");
    expect(text).toContain("GPU");
    expect(text).toContain("压测");
  });

  it("never emits internal accounting terms", () => {
    const text = joinedText(generateConfirmationItems(input, presentation));
    for (const term of INTERNAL_TERMS) {
      expect(text.includes(term), `出现内部词：${term}`).toBe(false);
    }
  });

  it("includes the hardware item when hardware exists and marks unpriced amounts as fill-in", () => {
    const withHardware = breakdown();
    if (withHardware.config.mode !== "project") throw new Error("fixture must be project mode");
    withHardware.config.mixedItems!.push({ id: "i3", kind: "hardware", name: "GPU 服务器", note: "", roleId: "", taxCategory: "hardware_13", days: 0, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null });
    const items = generateConfirmationItems({ ...input, revision: { revisionNo: 3, breakdownJson: withHardware } }, presentation);
    const hardware = items.find(item => item.ruleKey === "hardware-amount");
    expect(hardware).toBeDefined();
    expect(hardware?.replyMode).toBe("fill_blank");
  });

  it("falls back to product items without project-only topics", () => {
    const productBreakdown = {
      pricingVersion: "quote-pricing-v3", mode: "product", priceBookVersion: 1,
      config: { mode: "product", editionKey: "standard", seats: 30, storageGb: 100, projects: 10, termMonths: 12, taxMode: "inclusive", manualDiscountPercent: 0, addons: [] },
      lines: [], totals: input.revision!.breakdownJson.totals,
      flags: { requiresApproval: false, approvalThresholdPercent: 10, maxManualDiscountPercent: 10 },
      warnings: [],
    } as unknown as QuoteBreakdown;
    const items = generateConfirmationItems({ ...input, revision: { revisionNo: 1, breakdownJson: productBreakdown } }, presentation);
    const topics = items.map(item => item.ruleKey);
    expect(topics).toContain("product-scope");
    expect(topics).toContain("deployment");
    expect(topics).not.toContain("scope");
    expect(topics).not.toContain("hardware-amount");
  });

  it("sanitizes internal semantics from risky text while keeping safe clauses", () => {
    expect(sanitizeCustomerText("本项按人天报价；成本率 30%。")).not.toContain("成本");
    expect(sanitizeCustomerText("暂按 3 场培训估算。")).toContain("培训");
    const allInternal = sanitizeCustomerText("内部参数未定");
    expect(allInternal.length).toBeGreaterThan(0);
    expect(allInternal).not.toContain("内部");
  });

  it("deduplicates by rule key so each topic appears once", () => {
    const items = generateConfirmationItems(input, presentation);
    const keys = items.map(item => item.ruleKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
