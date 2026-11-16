import { describe, expect, it } from "vitest";
import {
  PRICE_BOOK_CATALOG_SEEDS,
  PRICE_BOOK_LABOR_SEEDS,
  PriceBookRulesSchema,
  defaultPriceBookRules,
  mergePriceBookCatalogSeeds,
  priceBookCatalogEntries,
  type PriceBookRules,
} from "./quote";

/** 四大类全口径价目表：种子、幂等合并与报价页点选条目。 */

/** 直接构造规则对象（不预先 parse），以便断言 schema 会拦截非法数据。 */
function rulesWith(overrides: Partial<PriceBookRules> = {}): PriceBookRules {
  return { ...defaultPriceBookRules(), ...overrides };
}

describe("四大类全口径价目表默认值", () => {
  it("默认价目表包含人力 5 条与硬件/云/软件差旅 9 条种子，并通过 schema 校验", () => {
    const rules = defaultPriceBookRules();
    expect(PRICE_BOOK_LABOR_SEEDS).toHaveLength(5);
    expect(PRICE_BOOK_CATALOG_SEEDS).toHaveLength(9);
    for (const seed of PRICE_BOOK_LABOR_SEEDS) {
      expect(rules.laborRoles.some(role => role.key === seed.key)).toBe(true);
    }
    for (const seed of PRICE_BOOK_CATALOG_SEEDS) {
      expect(rules.catalogItems.some(item => item.key === seed.key)).toBe(true);
    }
    expect(() => PriceBookRulesSchema.parse(rules)).not.toThrow();
  });

  it("种子数值与需求一致：人力 5 条、硬件 3 条、云与 Token 3 条、软件与差旅 3 条", () => {
    const rules = rulesWith();
    const labor = new Map(rules.laborRoles.map(role => [role.key, role]));
    expect(labor.get("fde_junior")!.costDailyRate).toBe(1_400);
    expect(labor.get("fde_junior")!.dailyRate).toBe(2_600);
    expect(labor.get("fde_mid")!.costDailyRate).toBe(1_900);
    expect(labor.get("fde_mid")!.dailyRate).toBe(3_600);
    expect(labor.get("fde_senior")!.costDailyRate).toBe(2_600);
    expect(labor.get("fde_senior")!.dailyRate).toBe(5_000);
    expect(labor.get("llm_expert")!.costDailyRate).toBe(3_200);
    expect(labor.get("llm_expert")!.dailyRate).toBe(6_500);
    expect(labor.get("principal_architect")!.costDailyRate).toBe(3_500);
    expect(labor.get("principal_architect")!.dailyRate).toBe(7_200);
    expect(labor.get("fde_junior")!.taxCategory).toBe("service_6");

    const catalog = new Map(rules.catalogItems.map(item => [item.key, item]));
    expect(catalog.get("appliance-light-inference")).toMatchObject({ category: "hardware", unit: "per_unit", listPrice: 68_000, costPrice: 60_000, taxCategory: "hardware_13" });
    expect(catalog.get("appliance-train-8card")).toMatchObject({ category: "hardware", unit: "per_unit", listPrice: 205_000, costPrice: 180_000, taxCategory: "hardware_13" });
    expect(catalog.get("network-rack-bundle")).toMatchObject({ category: "hardware", unit: "per_set", listPrice: 30_000, costPrice: 25_000, taxCategory: "hardware_13" });
    expect(catalog.get("token-annual-100m")).toMatchObject({ category: "cloud", unit: "per_year", listPrice: 18_000, costPrice: 12_000, taxCategory: "service_6" });
    expect(catalog.get("gpu-cloud-card-month")).toMatchObject({ category: "cloud", unit: "per_month", listPrice: 20_000, costPrice: 15_000, taxCategory: "service_6" });
    expect(catalog.get("cloud-host-vector-annual")).toMatchObject({ category: "cloud", unit: "per_year", listPrice: 24_000, costPrice: 18_000, taxCategory: "service_6" });
    expect(catalog.get("license-multi-agent")).toMatchObject({ category: "software_expense", unit: "per_set", listPrice: 60_000, costPrice: 5_000, taxCategory: "software_license_13" });
    expect(catalog.get("travel-onsite-package")).toMatchObject({ category: "software_expense", unit: "per_person_day", listPrice: 1_000, costPrice: 800, taxCategory: "service_6" });
    expect(catalog.get("security-audit-third-party")).toMatchObject({ category: "software_expense", unit: "per_time", listPrice: 22_000, costPrice: 15_000, taxCategory: "service_6" });
  });

  it("重复 key 与成本高于报价的条目都会被 schema 拦截", () => {
    const rules = rulesWith({ catalogItems: [...PRICE_BOOK_CATALOG_SEEDS, { ...PRICE_BOOK_CATALOG_SEEDS[0] }] });
    expect(() => PriceBookRulesSchema.parse(rules)).toThrow(/key 重复/u);
    const overCost = rulesWith({ catalogItems: [{ ...PRICE_BOOK_CATALOG_SEEDS[0], costPrice: PRICE_BOOK_CATALOG_SEEDS[0].listPrice + 1 }] });
    expect(() => PriceBookRulesSchema.parse(overCost)).toThrow(/内部成本不能高于对外报价/u);
  });
});

describe("幂等种子合并", () => {
  it("首次补齐四大类种子，第二次不再写入且不覆盖已维护的数值", () => {
    const legacy = rulesWith({
      laborRoles: [{ key: "project_manager", name: "项目经理", dailyRate: 4_800, costDailyRate: 2_600 }],
      catalogItems: [],
    });
    const first = mergePriceBookCatalogSeeds(legacy);
    expect(first.addedLaborKeys).toHaveLength(PRICE_BOOK_LABOR_SEEDS.length);
    expect(first.addedCatalogKeys).toHaveLength(PRICE_BOOK_CATALOG_SEEDS.length);
    expect(first.rules.laborRoles.map(role => role.key)).toContain("project_manager");
    expect(first.rules.laborRoles.at(-1)!.key).toBe(PRICE_BOOK_LABOR_SEEDS.at(-1)!.key);

    // 管理员把种子条目改价后，再次合并不能把数值改回去。
    const maintained: PriceBookRules = {
      ...first.rules,
      catalogItems: first.rules.catalogItems.map(item => item.key === "appliance-light-inference" ? { ...item, listPrice: 70_000, costPrice: 62_000 } : item),
      laborRoles: first.rules.laborRoles.map(role => role.key === "fde_junior" ? { ...role, dailyRate: 2_800 } : role),
    };
    const second = mergePriceBookCatalogSeeds(maintained);
    expect(second.addedLaborKeys).toHaveLength(0);
    expect(second.addedCatalogKeys).toHaveLength(0);
    expect(second.rules.catalogItems.find(item => item.key === "appliance-light-inference")).toMatchObject({ listPrice: 70_000, costPrice: 62_000 });
    expect(second.rules.laborRoles.find(role => role.key === "fde_junior")).toMatchObject({ dailyRate: 2_800 });
  });

  it("只补缺失 key，不重复已有条目", () => {
    const partial = rulesWith({ catalogItems: PRICE_BOOK_CATALOG_SEEDS.slice(0, 3) });
    const merged = mergePriceBookCatalogSeeds(partial);
    expect(merged.addedCatalogKeys).toHaveLength(PRICE_BOOK_CATALOG_SEEDS.length - 3);
    expect(new Set(merged.rules.catalogItems.map(item => item.key)).size).toBe(PRICE_BOOK_CATALOG_SEEDS.length);
  });
});

describe("报价页点选条目", () => {
  it("四大类都可枚举，人力条目复用角色单价并按人月展示", () => {
    const rules = rulesWith({
      laborRoles: [
        { key: "fde_mid", name: "中级 FDE 工程师", dailyRate: 3_600, costDailyRate: 1_900 },
        { key: "architect_monthly", name: "架构师（人月）", dailyRate: 2_000, costDailyRate: 1_000, unit: "per_person_month" },
      ],
    });
    const entries = priceBookCatalogEntries(rules);
    const categories = new Set(entries.map(entry => entry.category));
    expect(categories).toEqual(new Set(["labor", "hardware", "cloud", "software_expense"]));

    const mid = entries.find(entry => entry.key === "fde_mid")!;
    expect(mid).toMatchObject({ category: "labor", unit: "per_person_day", listPrice: 3_600, costPrice: 1_900, taxCategory: "service_6", laborRoleKey: "fde_mid" });

    const monthly = entries.find(entry => entry.key === "architect_monthly")!;
    expect(monthly.unit).toBe("per_person_month");
    expect(monthly.listPrice).toBe(2_000 * rules.projectSettings.daysPerMonth);
    expect(monthly.costPrice).toBe(1_000 * rules.projectSettings.daysPerMonth);

    const license = entries.find(entry => entry.key === "license-multi-agent")!;
    expect(license).toMatchObject({ category: "software_expense", unit: "per_set", listPrice: 60_000, costPrice: 5_000, taxCategory: "software_license_13" });
    expect(license.laborRoleKey).toBeUndefined();
  });

  it("缺少成本单价时条目保留未知成本，不推测成本率", () => {
    const entries = priceBookCatalogEntries(rulesWith({
      catalogItems: [{ key: "custom-cloud", name: "自定义云资源", category: "cloud", unit: "per_month", listPrice: 10_000, taxCategory: "service_6" }],
    }));
    const custom = entries.find(entry => entry.key === "custom-cloud")!;
    expect(custom.costPrice).toBeUndefined();
  });
});
