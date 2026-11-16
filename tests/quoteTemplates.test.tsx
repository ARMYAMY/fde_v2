import { describe, expect, it } from "vitest";
import { builderItemsToProjectConfig } from "@contracts/builder";
import { computeQuote, defaultPriceBookRules, priceBookCatalogEntries, QuoteConfigSchema, type PriceBookRules } from "@contracts/quote";
import type { BuilderRole } from "@contracts/builder";
import { QUOTE_TEMPLATES, buildTemplateDraft } from "../src/lib/quoteTemplates";

function context(rules: PriceBookRules) {
  const roles: BuilderRole[] = rules.laborRoles.map(role => ({
    id: role.key,
    name: role.name,
    costPerDay: role.costDailyRate,
    pricePerDay: role.dailyRate,
  }));
  return { roles, catalog: priceBookCatalogEntries(rules) };
}

describe("报价列表空状态的模板快速开始", () => {
  const rules = defaultPriceBookRules();
  const ctx = context(rules);

  it("三张模板卡都生成结构合法的草稿，明细行数不少于 3", () => {
    expect(QUOTE_TEMPLATES).toHaveLength(3);
    for (const template of QUOTE_TEMPLATES) {
      const built = buildTemplateDraft(template, ctx);
      expect(built).not.toBeNull();
      expect(built!.draft.items.length).toBeGreaterThanOrEqual(3);
      expect(built!.draft.discountPct).toBe(100);
      expect(built!.title).toContain("模板");
    }
  });

  it("人力行沿用价目表角色、按量行沿用价目表单价，金额由既有规则算出", () => {
    for (const template of QUOTE_TEMPLATES) {
      const built = buildTemplateDraft(template, ctx);
      for (const item of built!.draft.items) {
        if (item.kind === "custom" || item.kind === "training" || item.kind === "outsourcing") {
          expect(ctx.roles.some(role => role.id === item.roleId)).toBe(true);
        } else {
          const entry = ctx.catalog.find(candidate => candidate.key === item.catalogKey);
          expect(entry).toBeTruthy();
          expect(item.unitPrice).toBe(entry!.listPrice);
          expect(item.quantity).toBeGreaterThan(0);
        }
      }
      const parsed = QuoteConfigSchema.parse(builderItemsToProjectConfig(built!.draft.items, built!.draft.discountPct));
      const breakdown = computeQuote(parsed, rules, 1);
      // 前端不写死总计：金额完全由既有计价规则产出。
      expect(breakdown.totals.totalCents).toBeGreaterThan(0);
      expect(typeof breakdown.projectSummary?.marginPercent).toBe("number");
    }
  });

  it("模板口径与描述一致：软件 License / 混合税率 / 实训+驻场", () => {
    const agentSoftware = buildTemplateDraft(QUOTE_TEMPLATES[0], ctx)!;
    expect(agentSoftware.draft.items.some(item => item.taxCategory === "software_license_13")).toBe(true);

    const computeCenter = buildTemplateDraft(QUOTE_TEMPLATES[1], ctx)!;
    expect(computeCenter.draft.items.some(item => item.taxCategory === "hardware_13")).toBe(true);
    expect(computeCenter.draft.items.some(item => item.taxCategory === "service_6")).toBe(true);

    const trainingOnsite = buildTemplateDraft(QUOTE_TEMPLATES[2], ctx)!;
    expect(trainingOnsite.draft.items.some(item => item.kind === "training")).toBe(true);
    expect(trainingOnsite.draft.items.some(item => item.kind === "outsourcing")).toBe(true);
  });

  it("价目表缺少人力角色时返回 null，由列表页提示而不是硬塞缺价明细", () => {
    const emptyRules = { ...rules, laborRoles: [], catalogItems: [] };
    const emptyCtx = context(emptyRules);
    expect(buildTemplateDraft(QUOTE_TEMPLATES[0], emptyCtx)).toBeNull();
  });
});
