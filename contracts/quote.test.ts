import { describe, expect, it } from "vitest";
import {
  canDeleteQuoteStatus,
  computeQuote,
  defaultPriceBookRules,
  QUOTE_DELETABLE_STATUSES,
  normalizeQuoteConfig,
  quoteFingerprintInput,
  QuotePricingError,
  stableStringify,
  type ProductQuoteConfig,
  type QuoteConfig,
} from "./quote";

// Expected amounts below are independently calculated from the public demo catalog.
const rules = defaultPriceBookRules();

function config(overrides: Partial<ProductQuoteConfig> = {}): QuoteConfig {
  return {
    mode: "product",
    editionKey: "standard",
    seats: 20,
    storageGb: 500,
    projects: 5,
    termMonths: 12,
    taxMode: "inclusive",
    addons: [],
    manualDiscountPercent: 0,
    ...overrides,
  };
}

function total(configOverrides: Partial<QuoteConfig> = {}) {
  const result = computeQuote(config(configOverrides), rules, 1);
  return result.totals.totalCents;
}

describe("quote pricing engine", () => {
  it("prices the base package without overage", () => {
    const result = computeQuote(config(), rules, 1);
    expect(result.totals.subtotalCents).toBe(100_000);
    expect(result.totals.totalCents).toBe(100_000);
    expect(result.totals.taxCents).toBe(Math.round((100_000 * 0.06) / 1.06));
    expect(result.lines.map(line => line.key)).toEqual(["base", "tax"]);
  });

  it("charges overage seats, storage and projects at annual unit prices", () => {
    const result = computeQuote(
      config({ seats: 30, storageGb: 600, projects: 7 }),
      rules,
      1
    );
    const seats = result.lines.find(line => line.key === "overage-seats");
    const storage = result.lines.find(line => line.key === "overage-storage");
    const projects = result.lines.find(line => line.key === "overage-projects");
    expect(seats?.amountCents).toBe(10 * 100_000);
    expect(storage?.amountCents).toBe(100 * 100_000);
    expect(projects?.amountCents).toBe(2 * 100_000);
    expect(result.totals.subtotalCents).toBe(
      100_000 + 1_000_000 + 10_000_000 + 200_000
    );
  });

  it("applies multi-year and volume discounts to recurring fees only", () => {
    const result = computeQuote(
      config({
        editionKey: "professional",
        seats: 100,
        termMonths: 24,
        addons: [{ key: "implementation", quantity: 1 }],
      }),
      rules,
      1
    );
    const term = result.lines.find(line => line.key === "term-discount");
    const volume = result.lines.find(line => line.key === "volume-discount");
    const implementation = result.lines.find(
      line => line.key === "addon-implementation"
    );
    expect(term?.amountCents).toBe(-Math.round(
      ((200_000 * 2 + 50 * 200_000 * 2) * 3) / 100
    ));
    expect(volume?.amountCents).toBe(-Math.round(
      ((200_000 * 2 + 50 * 200_000 * 2 - 612_000) * 8) / 100
    ));
    expect(implementation?.amountCents).toBe(100_000);
    expect(result.totals.oneTimeGrossCents).toBe(100_000);
  });

  it("prices per-month, per-year and per-day addons by contract length", () => {
    const result = computeQuote(
      config({
        termMonths: 24,
        addons: [
          { key: "dedicated_support", quantity: 2 },
          { key: "extra_backup", quantity: 1 },
          { key: "training", quantity: 3 },
        ],
      }),
      rules,
      1
    );
    expect(
      result.lines.find(line => line.key === "addon-dedicated_support")
        ?.amountCents
    ).toBe(300_000 * 2 * 24);
    expect(
      result.lines.find(line => line.key === "addon-extra_backup")?.amountCents
    ).toBe(400_000 * 2);
    expect(
      result.lines.find(line => line.key === "addon-training")?.amountCents
    ).toBe(200_000 * 3);
  });

  it("applies the manual discount after other discounts and flags approval", () => {
    const result = computeQuote(
      config({ manualDiscountPercent: 15, taxMode: "exclusive" }),
      rules,
      1
    );
    const manual = result.lines.find(line => line.key === "manual-discount");
    expect(manual?.amountCents).toBe(-15_000);
    expect(result.flags.requiresApproval).toBe(true);
    expect(result.totals.discountCents).toBe(15_000);
    expect(result.totals.totalCents).toBe(
      100_000 - 15_000 + Math.round((100_000 - 15_000) * 0.06)
    );
  });

  it("treats inclusive tax as informational, not additive", () => {
    const result = computeQuote(
      config({ taxMode: "inclusive" }),
      rules,
      1
    );
    const tax = result.lines.find(line => line.key === "tax");
    expect(tax?.informational).toBe(true);
    const lineSum = result.lines
      .filter(line => !line.informational)
      .reduce((sum, line) => sum + line.amountCents, 0);
    expect(lineSum).toBe(result.totals.totalCents);
  });

  it("prices project phases by labor days, expenses, management and contingency", () => {
    const project: QuoteConfig = {
      mode: "project",
      phases: [
        { key: "discovery", name: "调研设计", lines: [
          { roleKey: "fde_engineer", days: 5 },
          { roleKey: "solution_architect", days: 3 },
        ] },
        { key: "delivery", name: "开发交付", lines: [
          { roleKey: "developer", days: 10 },
        ] },
      ],
      expenses: [{ key: "travel", quantity: 5 }],
      taxMode: "inclusive",
      manualDiscountPercent: 0,
    };
    const result = computeQuote(project, rules, 1);
    expect(result.mode).toBe("project");
    expect(result.totals.subtotalCents).toBe(
      300_000 * 5 + 200_000 * 3 + 400_000 * 10 + 500_000 * 5 +
      Math.round((300_000 * 5 + 200_000 * 3 + 400_000 * 10) * 0.08) +
      Math.round((300_000 * 5 + 200_000 * 3 + 400_000 * 10) * 0.05)
    );
    expect(result.projectSummary).toMatchObject({
      laborCents: 6_100_000,
      expenseCents: 2_500_000,
      overheadCents: 488_000 + 305_000,
      internalCostCents: 3_050_000,
    });
    // v3 真实毛利：P = 未税收入 − 成本 − 附加税及印花税（0.8%）。
    expect(result.projectSummary?.marginCents).toBe(9_393_000 - 531_679 - 3_050_000 - Math.round((9_393_000 - 531_679) * 0.008));
    expect(result.lines.some(line => line.key === "project-management")).toBe(true);
    expect(result.lines.some(line => line.key === "project-contingency")).toBe(true);
  });

  it("rejects project quotes with unknown roles or an unconfigured labor catalog", () => {
    expect(() =>
      computeQuote({
        mode: "project",
        phases: [{ key: "p", name: "阶段", lines: [{ roleKey: "missing", days: 1 }] }],
        expenses: [],
        taxMode: "inclusive",
        manualDiscountPercent: 0,
      }, rules, 1)
    ).toThrowError(/不存在的人力角色/);

    const emptyRules = { ...rules, laborRoles: [] };
    expect(() =>
      computeQuote({
        mode: "project",
        phases: [{ key: "p", name: "阶段", lines: [{ roleKey: "fde_engineer", days: 1 }] }],
        expenses: [],
        taxMode: "inclusive",
        manualDiscountPercent: 0,
      }, emptyRules, 1)
    ).toThrowError(/尚未配置人力单价/);
  });

  it("rejects unknown editions, addons, terms and excessive discounts", () => {
    expect(() =>
      computeQuote(config({ editionKey: "missing" }), rules, 1)
    ).toThrowError(QuotePricingError);
    expect(() =>
      computeQuote(
        config({ addons: [{ key: "missing", quantity: 1 }] }),
        rules,
        1
      )
    ).toThrowError(/不存在增值服务/);
    expect(() =>
      computeQuote(config({ termMonths: 18 }), rules, 1)
    ).toThrowError(/订阅期/);
    expect(() =>
      computeQuote(config({ manualDiscountPercent: 25 }), rules, 1)
    ).toThrowError(/超过上限/);
    expect(() =>
      computeQuote(
        config({
          addons: [
            { key: "training", quantity: 1 },
            { key: "training", quantity: 2 },
          ],
        }),
        rules,
        1
      )
    ).toThrowError(/重复选择/);
  });

  it("is deterministic and stable regardless of addon order", () => {
    const a = computeQuote(
      config({
        addons: [
          { key: "training", quantity: 2 },
          { key: "implementation", quantity: 1 },
        ],
      }),
      rules,
      1
    );
    const b = computeQuote(
      config({
        addons: [
          { key: "implementation", quantity: 1 },
          { key: "training", quantity: 2 },
        ],
      }),
      rules,
      1
    );
    expect(a.totals).toEqual(b.totals);
    const ordered = quoteFingerprintInput(
      normalizeQuoteConfig(
        config({
          addons: [
            { key: "training", quantity: 2 },
            { key: "implementation", quantity: 1 },
          ],
        })
      ),
      "hash"
    );
    const reversed = quoteFingerprintInput(
      normalizeQuoteConfig(
        config({
          addons: [
            { key: "implementation", quantity: 1 },
            { key: "training", quantity: 2 },
          ],
        })
      ),
      "hash"
    );
    expect(stableStringify(ordered)).toBe(stableStringify(reversed));
  });

  it("keeps the total identical when the same inputs are recalculated", () => {
    const first = computeQuote(config({ seats: 42 }), rules, 3);
    const second = computeQuote(config({ seats: 42 }), rules, 3);
    expect(second).toEqual(first);
    expect(total({ seats: 42 })).toBe(first.totals.totalCents);
  });
});

describe("报价软删除的状态白名单", () => {
  it("只有草稿（测算中）可删，审批链路及已生效状态一律拒绝", () => {
    expect(QUOTE_DELETABLE_STATUSES).toEqual(["draft"]);
    expect(canDeleteQuoteStatus("draft")).toBe(true);
    for (const status of ["pending_approval", "sent", "accepted", "rejected", "expired", "archived"] as const) {
      expect(canDeleteQuoteStatus(status)).toBe(false);
    }
  });
});
