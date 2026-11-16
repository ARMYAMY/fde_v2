import { describe, expect, it } from "vitest";
import { computeQuote, defaultPriceBookRules, type QuoteConfig } from "./quote";
import { diffQuoteBreakdowns, summarizeQuoteDiff } from "./quoteDiff";

const rules = defaultPriceBookRules();
rules.laborRoles = [
  { key: "architect", name: "解决方案架构师", dailyRate: 2000, costDailyRate: 1000 },
  { key: "developer", name: "开发工程师", dailyRate: 1200, costDailyRate: 500 },
];
rules.projectSettings = { managementPercent: 0, contingencyPercent: 0, marginFloorPercent: 35, hardwareMarginFloorPercent: 8, hardwareTaxPercent: 13, softwareLicenseTaxPercent: 13, softwareEffectiveTaxPercent: 3, surchargeAndStampPercent: 0.8, stampDutyPercent: 0.03, daysPerMonth: 20 };

const config = (days: number, extra: boolean): QuoteConfig => ({
  mode: "project",
  phases: [
    { key: "design", name: "方案设计", lines: [{ roleKey: "architect", days }] },
    ...(extra ? [{ key: "build", name: "开发交付", lines: [{ roleKey: "developer", days: 5 }] }] : []),
  ],
  expenses: [],
  taxMode: "exclusive",
  manualDiscountPercent: 0,
});

describe("quoteDiff — 版本并排对比", () => {
  it("识别调整、新增与未变行，并给出逐行金额", () => {
    const base = computeQuote(config(5, false), rules, 1);
    const target = computeQuote(config(7, true), rules, 1);
    const rows = diffQuoteBreakdowns(base, target);
    const changed = rows.filter(row => row.status !== "unchanged");
    expect(changed.some(row => row.status === "modified" && row.baseAmountCents != null && row.targetAmountCents != null)).toBe(true);
    expect(changed.some(row => row.status === "added" && row.targetAmountCents != null && row.baseAmountCents == null)).toBe(true);
    expect(rows.every(row => row.status !== "removed")).toBe(true);
  });

  it("汇总含税总价与毛利率差额，缺少版本时返回空", () => {
    const base = computeQuote(config(5, false), rules, 1);
    const target = computeQuote(config(7, true), rules, 1);
    const summary = summarizeQuoteDiff(base, target);
    expect(summary.totalCents.base).toBe(base.totals.totalCents);
    expect(summary.totalCents.target).toBe(target.totals.totalCents);
    expect(summary.totalCents.deltaCents).toBe(target.totals.totalCents - base.totals.totalCents);
    expect(summarizeQuoteDiff(base, undefined).totalCents.target).toBeNull();
    expect(diffQuoteBreakdowns(base, undefined)).toEqual([]);
  });
});
