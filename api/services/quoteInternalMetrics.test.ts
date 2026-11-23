import { describe, expect, it } from "vitest";
import type { QuoteBreakdown } from "@contracts/quote";
import { redactInternalMetricsFor } from "./quoteInternalMetrics";

const breakdown = {
  pricingVersion: "quote-pricing-v3",
  lines: [{ id: "L1", name: "开发", category: "software", amountCents: 100_000, qty: 1, unitPriceCents: 100_000, taxCategory: "software" }],
  totals: { subtotalCents: 100_000, taxCents: 6_000, totalCents: 106_000, discountCents: 0, manualDiscountCents: 0 },
  projectSummary: {
    laborCents: 80_000,
    expenseCents: 5_000,
    overheadCents: 3_000,
    internalCostCents: 88_000,
    missingCostRates: false,
    surchargeCents: 0,
    rebateCents: 0,
    marginCents: 12_000,
    marginPercent: 12,
    belowMarginFloor: false,
    redlineBreaches: [],
  },
  flags: {},
} as unknown as QuoteBreakdown;

type Rev = { revisionNo: number; breakdownJson: QuoteBreakdown };

describe("quote.get 内部测算字段按角色裁剪", () => {
  it("负责人/管理员/审批人：原样返回", () => {
    const revisions: Rev[] = [{ revisionNo: 1, breakdownJson: breakdown }];
    expect(redactInternalMetricsFor(revisions, true)).toBe(revisions);
  });

  it("普通可读用户：projectSummary 被置空，客户侧金额保留", () => {
    const out = redactInternalMetricsFor<Rev>([{ revisionNo: 1, breakdownJson: breakdown }], false);
    expect(out[0].breakdownJson.projectSummary).toBeUndefined();
    expect(out[0].breakdownJson.totals.totalCents).toBe(106_000);
    expect(out[0].breakdownJson.lines).toHaveLength(1);
    // 不修改输入对象（浅拷贝）。
    expect(breakdown.projectSummary).toBeDefined();
  });
});
