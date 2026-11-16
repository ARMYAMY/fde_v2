import { describe, expect, it } from "vitest";
import {
  DEFAULT_TAX_CONFIG,
  computeBuilderQuote,
  instantiateCatalogEntry,
  isMoneyBasedItem,
  itemEffortDays,
  itemQuantity,
  type BuilderCatalogEntry,
  type BuilderItem,
  type BuilderRole,
} from "./builder";
import { PRICE_BOOK_CATALOG_SEEDS, PRICE_BOOK_LABOR_SEEDS, priceBookCatalogEntries, defaultPriceBookRules } from "./quote";

/** 报价页插入四大类价目后的确定性计价：数量 × 单价、毛利、税目与红线。 */

const ROLES: BuilderRole[] = [
  { id: "fde_mid", name: "中级 FDE 工程师", pricePerDay: 3_600, costPerDay: 1_900 },
];

const hardwareEntry: BuilderCatalogEntry = {
  key: "appliance-light-inference",
  name: "轻量推理一体机节点（单/双卡）",
  category: "hardware",
  unit: "per_unit",
  listPrice: 68_000,
  costPrice: 60_000,
  taxCategory: "hardware_13",
};
const tokenEntry: BuilderCatalogEntry = {
  key: "token-annual-100m",
  name: "大模型 API Token 预充值年包（1 亿 Token 额度）",
  category: "cloud",
  unit: "per_year",
  listPrice: 18_000,
  costPrice: 12_000,
  taxCategory: "service_6",
};
const licenseEntry: BuilderCatalogEntry = {
  key: "license-multi-agent",
  name: "自研 Multi-Agent 平台/底座软件 License",
  category: "software_expense",
  unit: "per_set",
  listPrice: 60_000,
  costPrice: 5_000,
  taxCategory: "software_license_13",
};
const travelEntry: BuilderCatalogEntry = {
  key: "travel-onsite-package",
  name: "异地交付/培训差旅食宿包干",
  category: "software_expense",
  unit: "per_person_day",
  listPrice: 1_000,
  costPrice: 800,
  taxCategory: "service_6",
};

function insert(entry: BuilderCatalogEntry, overrides: Partial<BuilderItem> = {}): BuilderItem {
  const item = instantiateCatalogEntry(entry, ROLES[0].id, DEFAULT_TAX_CONFIG);
  return { ...item, ...overrides };
}

describe("价目表条目实例化", () => {
  it("硬件一体机按台计费，带出默认成本、报价、单位与 13% 硬件税目", () => {
    const item = instantiateCatalogEntry(hardwareEntry, ROLES[0].id, DEFAULT_TAX_CONFIG);
    expect(item.kind).toBe("hardware");
    expect(item.unit).toBe("per_unit");
    expect(item.quantity).toBe(1);
    expect(item.unitPrice).toBe(68_000);
    expect(item.unitCost).toBe(60_000);
    expect(item.taxCategory).toBe("hardware_13");
    expect(item.catalogKey).toBe("appliance-light-inference");
    expect(item.catalogCategory).toBe("hardware");
    expect(item.roleId).toBe("");
    expect(itemEffortDays(item, DEFAULT_TAX_CONFIG)).toBe(0);
    expect(isMoneyBasedItem(item)).toBe(true);
  });

  it("云与 Token 年包、软件 License、差旅包干都按量计费且带出对应税目", () => {
    const token = instantiateCatalogEntry(tokenEntry, ROLES[0].id, DEFAULT_TAX_CONFIG);
    expect(token.kind).toBe("supply");
    expect(token.unit).toBe("per_year");
    expect(token.taxCategory).toBe("service_6");
    const license = instantiateCatalogEntry(licenseEntry, ROLES[0].id, DEFAULT_TAX_CONFIG);
    expect(license.kind).toBe("supply");
    expect(license.unit).toBe("per_set");
    expect(license.taxCategory).toBe("software_license_13");
    const travel = instantiateCatalogEntry(travelEntry, ROLES[0].id, DEFAULT_TAX_CONFIG);
    expect(travel.kind).toBe("supply");
    expect(travel.unit).toBe("per_person_day");
    expect(travel.unitPrice).toBe(1_000);
    expect(travel.unitCost).toBe(800);
  });

  it("人力条目按人天走角色单价；人月条目按人月折算工作日展开", () => {
    const rules = defaultPriceBookRules();
    const entries = priceBookCatalogEntries(rules);
    const mid = entries.find(entry => entry.key === "fde_mid")!;
    const labor = instantiateCatalogEntry(mid, ROLES[0].id, DEFAULT_TAX_CONFIG);
    expect(labor.kind).toBe("custom");
    expect(labor.roleId).toBe("fde_mid");
    expect(labor.days).toBe(1);
    expect(labor.unitPrice).toBeUndefined();
    expect(itemEffortDays(labor, DEFAULT_TAX_CONFIG)).toBe(1);

    const monthly = instantiateCatalogEntry({ ...mid, unit: "per_person_month" }, ROLES[0].id, DEFAULT_TAX_CONFIG);
    expect(monthly.days).toBe(DEFAULT_TAX_CONFIG.daysPerMonth);
    expect(itemEffortDays(monthly, DEFAULT_TAX_CONFIG)).toBe(DEFAULT_TAX_CONFIG.daysPerMonth);
  });
});

describe("数量 × 单价与红线判定", () => {
  it("硬件改数量后金额、税费、成本按整数分重算", () => {
    const item = insert(hardwareEntry, { quantity: 2 });
    const summary = computeBuilderQuote([item], ROLES, 100);
    const line = summary.lines[0];
    expect(line.listRevenueCents).toBe(136_000 * 100);
    expect(line.costCents).toBe(120_000 * 100);
    expect(line.taxCents).toBe(17_680 * 100);
    expect(line.taxCategory).toBe("hardware_13");
    expect(summary.buckets.hardware.revenueCents).toBe(136_000 * 100);
    expect(summary.buckets.hardware.marginPct).not.toBeNull();
    expect(line.belowFloor).toBe(false);
  });

  it("硬件跌到 8% 红线以下会给出硬件分流违约", () => {
    const item = insert(hardwareEntry, { quantity: 2 });
    const summary = computeBuilderQuote([item], ROLES, 90);
    expect(summary.belowFloor).toBe(true);
    expect(summary.redlineBreaches.map(breach => breach.bucket)).toEqual(["hardware"]);
    expect(summary.hardwareMarginPct).toBeLessThan(8);
    expect(summary.serviceMarginPct).toBeNull();
  });

  it("自研软件 License 计 13% 销项并按即征即退补回，红线走软件/服务 35%", () => {
    const summary = computeBuilderQuote([insert(licenseEntry)], ROLES, 100);
    const line = summary.lines[0];
    expect(line.taxCents).toBe(7_800 * 100);
    expect(line.surchargeCents).toBe(480 * 100);
    expect(line.rebateCents).toBe(6_000 * 100);
    const expectedMargin = 60_000 - 5_000 - 480 + 6_000;
    expect(line.marginCents).toBe(expectedMargin * 100);
    expect(line.floorPct).toBe(35);
    expect(summary.buckets.software.marginPct).toBeCloseTo(expectedMargin / 60_000 * 100, 6);
    expect(line.belowFloor).toBe(false);
  });

  it("Token 年包与差旅包干同走服务 6%，并按服务/软件红线给出跌破提示", () => {
    const summary = computeBuilderQuote([insert(tokenEntry), insert(travelEntry, { quantity: 10 })], ROLES, 100);
    expect(summary.totalTax).toBeCloseTo(18_000 * 0.06 + 10_000 * 0.06, 2);
    expect(summary.lines[1].costCents).toBe(8_000 * 100);
    expect(summary.buckets.hardware.revenueCents).toBe(0);
    // 差旅包干种子 1,000 / 800，单行毛利 19.2% 低于服务/软件 35% 红线；
    // 与 Token 年包合并后服务分流毛利 27.8%，仍然跌破，必须走审批。
    expect(summary.belowFloor).toBe(true);
    expect(summary.redlineBreaches.map(breach => breach.bucket)).toEqual(["software"]);
    expect(summary.serviceMarginPct).toBeCloseTo((18_000 - 12_000 - 144 + 10_000 - 8_000 - 80) / 28_000 * 100, 6);
    expect(summary.lines[1].belowFloor).toBe(true);
  });

  it("行内改单价改的是单价本身，改数量按数量 × 单价重算，人工一口价仍可覆盖整行", () => {
    const item = insert(tokenEntry, { quantity: 3 });
    expect(computeBuilderQuote([item], ROLES, 100).lines[0].listRevenueCents).toBe(54_000 * 100);

    const cheaper = insert(tokenEntry, { quantity: 3, unitPrice: 16_000 });
    expect(computeBuilderQuote([cheaper], ROLES, 100).lines[0].listRevenueCents).toBe(48_000 * 100);

    const override = insert(tokenEntry, { quantity: 3, priceOverride: 40_000 });
    expect(computeBuilderQuote([override], ROLES, 100).lines[0].listRevenueCents).toBe(40_000 * 100);
    expect(computeBuilderQuote([override], ROLES, 100).lines[0].referenceRevenueCents).toBe(54_000 * 100);
  });

  it("按量行缺成本单价时标记成本待补全，不给出达标/跌破结论", () => {
    const item = insert({ ...tokenEntry, costPrice: undefined });
    const summary = computeBuilderQuote([item], ROLES, 100);
    expect(summary.lines[0].missingCostRate).toBe(true);
    expect(summary.missingCostRates).toBe(true);
    expect(summary.belowFloor).toBe(false);
    expect(summary.redlineBreaches).toHaveLength(0);
  });

  it("人力 + 硬件 + 云 + 软件 + 差旅混排时软硬分流各自核算，不互相稀释", () => {
    const rules = defaultPriceBookRules();
    const entries = priceBookCatalogEntries(rules);
    const mid = entries.find(entry => entry.key === "fde_mid")!;
    const items = [
      instantiateCatalogEntry(mid, ROLES[0].id, DEFAULT_TAX_CONFIG),
      insert(hardwareEntry),
      insert(tokenEntry),
      insert(licenseEntry),
      insert(PRICE_BOOK_CATALOG_SEEDS.find(seed => seed.key === "travel-onsite-package") as BuilderCatalogEntry),
    ];
    const summary = computeBuilderQuote(items, ROLES, 100);
    expect(summary.lines).toHaveLength(5);
    expect(itemQuantity(items[1])).toBe(1);
    expect(summary.lines.reduce((total, line) => total + line.effortDays, 0)).toBe(1);
    expect(summary.taxBreakdown.find(entry => entry.category === "hardware_13")!.revenueCents).toBe(68_000 * 100);
    expect(summary.taxBreakdown.find(entry => entry.category === "software_license_13")!.revenueCents).toBe(60_000 * 100);
    expect(summary.buckets.hardware.revenueCents).toBe(68_000 * 100);
    expect(summary.buckets.software.revenueCents).toBe(summary.totals.revenueCents - summary.buckets.hardware.revenueCents);
    expect(PRICE_BOOK_LABOR_SEEDS.every(seed => rules.laborRoles.some(role => role.key === seed.key))).toBe(true);
  });
});
