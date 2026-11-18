import { describe, expect, it } from "vitest";
import "dotenv/config";

import { optimizeQuoteWithAi, BuilderOptimizeInputSchema } from "./quoteBuilderAiService";

/**
 * 真实中台联调（手动验证用，不在 CI 跑）：
 *   npx vitest run api/services/quoteBuilderOptimize.real.test.ts
 * 前置：.env 已含 OPENJIUWEN_* 与 FEATURE_OPENJIUWEN_AGENT=1，本机可访问 172.16.1.17。
 */
describe("optimizeQuoteWithAi note 走中台 agent（接入点2）", () => {
  it("三方案确定性生成 + note 来自中台 agent", { timeout: 90_000 }, async () => {
    const input = BuilderOptimizeInputSchema.parse({
      items: [
        {
          id: "line-1", kind: "custom", name: "方案设计（高级专家）", note: "", roleId: "architect",
          days: 30, factor: 1.4, taxCategory: "service_6", headcount: 0, months: 0,
          extraCost: 0, discountPct: null, priceOverride: null,
        },
        {
          id: "line-2", kind: "custom", name: "FDE 工程师交付", note: "", roleId: "fde_engineer",
          days: 50, factor: 1, taxCategory: "service_6", headcount: 0, months: 0,
          extraCost: 0, discountPct: null, priceOverride: null,
        },
      ],
      roles: [
        { id: "architect", name: "解决方案架构师", pricePerDay: 6500, costPerDay: 3000 },
        { id: "fde_engineer", name: "FDE 工程师", pricePerDay: 5000, costPerDay: 2500 },
      ],
      discountPct: 100,
      budgetTotal: 200_000,
      taxConfig: undefined,
    });
    const result = await optimizeQuoteWithAi(input, { operationTimeoutMs: 60_000 });
    // eslint-disable-next-line no-console
    console.info("plans:", result.plans.map(p => `${p.key} ${p.title} 总价=${p.grandTotal} 毛利率=${p.marginPct}%`));
    // eslint-disable-next-line no-console
    console.info("note:", result.note);
    expect(result.plans.length).toBeGreaterThanOrEqual(2);
    expect(result.note.length).toBeGreaterThan(20);
  });
});
