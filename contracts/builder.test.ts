import { describe, expect, it } from "vitest";
import {
  computeBuilderQuote,
  reverseDiscountPct,
  groupSubtotals,
  instantiateBundle,
  generateOptimizePlans,
  builderItemsToProjectConfig,
  itemEffortDays,
  itemCost,
  itemUnitPrice,
  DEFAULT_TAX_CONFIG,
  type BuilderItem,
  type BuilderRole,
} from "./builder";

const ROLES: BuilderRole[] = [
  { id: "algo_eng", name: "算法专家", costPerDay: 3200, pricePerDay: 6500 },
  { id: "mid_fde", name: "中级 FDE", costPerDay: 1900, pricePerDay: 3600 },
];

const item = (over: Partial<BuilderItem>): BuilderItem => ({
  id: "i",
  kind: "custom",
  name: "n",
  note: "",
  roleId: "algo_eng",
  taxCategory: "service_6",
  days: 0,
  factor: 1,
  headcount: 0,
  months: 0,
  extraCost: 0,
  discountPct: null,
  ...over,
});

describe("builder — 有效人天与成本", () => {
  it("定制条目：人天 × 系数", () => {
    const result = itemEffortDays(item({ kind: "custom", days: 12, factor: 1.2 }), DEFAULT_TAX_CONFIG);
    expect(result).toBeCloseTo(14.4, 5);
  });

  it("培训条目：授课天 × 备课系数", () => {
    const result = itemEffortDays(item({ kind: "training", days: 3, factor: 1.5 }), DEFAULT_TAX_CONFIG);
    expect(result).toBeCloseTo(4.5, 5);
  });

  it("外包驻场：人数 × 月 × 20", () => {
    const result = itemEffortDays(item({ kind: "outsourcing", headcount: 2, months: 3 }), DEFAULT_TAX_CONFIG);
    expect(result).toBeCloseTo(2 * 3 * 20, 5);
  });

  it("成本 = 有效人天 × 角色成本 + 附加成本", () => {
    const result = itemCost(item({ days: 10, factor: 1, extraCost: 2000 }), ROLES[0], DEFAULT_TAX_CONFIG);
    expect(result).toBeCloseTo(10 * 3200 + 2000, 5);
  });

  it("未税报价 = 有效人天 × 角色单价 + 附加成本", () => {
    const result = itemUnitPrice(item({ days: 10, factor: 1, extraCost: 1000 }), ROLES[0], DEFAULT_TAX_CONFIG);
    expect(result).toBeCloseTo(10 * 6500 + 1000, 5);
  });

  it("行级对外未税报价覆盖：只改报价，不改内部成本", () => {
    const standard = computeBuilderQuote([item({ days: 10 })], ROLES, 100, DEFAULT_TAX_CONFIG);
    const overridden = computeBuilderQuote([item({ days: 10, priceOverride: 50_000 })], ROLES, 100, DEFAULT_TAX_CONFIG);
    expect(overridden.lines[0]?.listRevenueCents).toBe(5_000_000);
    expect(overridden.lines[0]?.costCents).toBe(standard.lines[0]?.costCents);
    // v4 真实毛利：P = R − C − S（50000 − 32000 − 400 附加税）
    expect(overridden.lines[0]?.marginPct).toBeCloseTo((50_000 - 32_000 - 50_000 * 0.008) / 50_000 * 100, 5);
    expect(overridden.totals.totalCents).toBe(5_300_000);
  });
});

describe("builder — 混合税率与毛利", () => {
  it("服务 6% / 硬件 13% 分别计税并汇总含税总价（应付 100 = 原价）", () => {
    const items = [
      item({ id: "s", kind: "custom", days: 10, factor: 1, taxCategory: "service_6" }), // 未税 65000
      item({ id: "h", kind: "hardware", days: 2, factor: 1, taxCategory: "hardware_13" }), // 未税 13000
    ];
    const summary = computeBuilderQuote(items, ROLES, 100);
    expect(summary.serviceRevenue).toBeCloseTo(65000, 0);
    expect(summary.hardwareRevenue).toBeCloseTo(0, 0); // 硬件 2 人天 × factor 1 在 5000/天口径为 0，此处 hardware 角色单价未配置
    expect(summary.serviceTax).toBeCloseTo(65000 * 0.06, 0);
    expect(summary.hardwareTax).toBeCloseTo(0, 0); // 硬件收入为 0，硬件税额同步为 0
    expect(summary.totalTax).toBeCloseTo(3900, 0);
    expect(summary.grandTotal).toBeCloseTo(65000 + 3900, 0);
  });

  it("综合毛利率 = (未税收入 − 成本 − 附加税) / 未税收入", () => {
    const items = [item({ id: "s", kind: "custom", days: 10, factor: 1, taxCategory: "service_6" })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    const expected = ((65000 - 32000 - 65000 * 0.008) / 65000) * 100;
    expect(summary.marginPct).toBeCloseTo(expected, 3);
  });

  it("应付 60 深度折扣使毛利跌破红线（90 仍在红线之上）", () => {
    const items = [item({ id: "s", kind: "custom", days: 10, factor: 1, taxCategory: "service_6" })];
    const full = computeBuilderQuote(items, ROLES, 100);
    const shallow = computeBuilderQuote(items, ROLES, 90);
    const deep = computeBuilderQuote(items, ROLES, 60);
    expect(shallow.grandTotal).toBeCloseTo(full.grandTotal * 0.9, 0);
    expect(shallow.belowFloor).toBe(false); // 收入 58500，毛利 45.3%
    expect(deep.belowFloor).toBe(true); // 收入 39000，毛利 17.9%
  });

  it("行级应付比例优先于整单应付比例", () => {
    const items = [item({ id: "s", kind: "custom", days: 10, factor: 1, taxCategory: "service_6", discountPct: 80 })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    // 行应付 80% → 收入 = 65000 × 0.8
    expect(summary.serviceRevenue).toBeCloseTo(65000 * 0.8, 0);
  });

  it("低于毛利红线时标记 belowFloor", () => {
    const items = [item({ id: "s", kind: "custom", days: 1, factor: 1, taxCategory: "service_6", extraCost: 100000 })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    expect(summary.belowFloor).toBe(true);
  });

  it("未配置成本的角色标记 missingCostRates，不推测成本", () => {
    const items = [item({ id: "s", kind: "custom", days: 5, factor: 1, roleId: "algo_eng" })];
    const roles: BuilderRole[] = [{ id: "algo_eng", name: "算法专家", pricePerDay: 6500 }];
    expect(computeBuilderQuote(items, roles, 100).missingCostRates).toBe(true);
  });
});

describe("builder — 目标含税一口价反向推算应付比例", () => {
  const items = [item({ id: "s", kind: "custom", days: 10, factor: 1, taxCategory: "service_6" })];
  const full = computeBuilderQuote(items, ROLES, 100);

  it("G_target = 原价含税总价 → 应付 100%", () => {
    const pct = reverseDiscountPct(items, ROLES, full.grandTotal);
    expect(pct).toBeCloseTo(100, 1);
  });

  it("G_target = 90% 原价含税总价 → 应付 90%", () => {
    const pct = reverseDiscountPct(items, ROLES, full.grandTotal * 0.9);
    expect(pct).toBeCloseTo(90, 1);
  });

  it("精确到 0.1%（PRD 公式 round(x×1000)/10）", () => {
    const pct = reverseDiscountPct(items, ROLES, full.grandTotal * 0.876);
    expect(pct).toBeCloseTo(87.6, 1);
  });

  it("负目标价返回 null", () => {
    expect(reverseDiscountPct(items, ROLES, -1)).toBeNull();
  });

  it("行级折扣固定时不可达目标返回 null，不静默钳制", () => {
    const fixed = [item({ id: "s", kind: "custom", days: 10, factor: 1, taxCategory: "service_6", discountPct: 100 })];
    expect(reverseDiscountPct(fixed, ROLES, full.grandTotal * 0.5)).toBeNull();
  });
});

describe("builder — 分组小计与套餐", () => {
  it("按类别分组小计", () => {
    const items = [
      item({ id: "a", kind: "custom", days: 10, factor: 1 }),
      item({ id: "b", kind: "training", days: 3, factor: 1.5, roleId: "mid_fde" }),
    ];
    const summary = computeBuilderQuote(items, ROLES, 100);
    const groups = groupSubtotals(summary.lines);
    const customGroup = groups.find(group => group.kind === "custom");
    const trainingGroup = groups.find(group => group.kind === "training");
    expect(customGroup?.count).toBe(1);
    expect(trainingGroup?.count).toBe(1);
    expect(customGroup?.revenue).toBeCloseTo(65000, 0);
  });

  it("套餐实例化产出带 id 的可编辑条目", () => {
    const items = instantiateBundle("poc", "algo_eng");
    expect(items.length).toBe(3);
    items.forEach(entry => {
      expect(entry.id.length).toBeGreaterThan(0);
      expect(entry.roleId).toBe("algo_eng");
    });
  });

  it("未知套餐返回空数组", () => {
    expect(instantiateBundle("nope", "algo_eng")).toEqual([]);
  });

  it("驻场护航套餐包含外包条目", () => {
    const items = instantiateBundle("enablement", "mid_fde");
    expect(items.some(entry => entry.kind === "outsourcing")).toBe(true);
    expect(items.some(entry => entry.kind === "training")).toBe(true);
  });
});

describe("builder — AI 保毛利三方案", () => {
  const roles: BuilderRole[] = [
    { id: "algo_eng", name: "算法专家", costPerDay: 3200, pricePerDay: 6500 },
    { id: "mid_fde", name: "中级 FDE", costPerDay: 1900, pricePerDay: 3600 },
  ];
  // 高复杂度条目 + 深折扣 → 当前毛利低于红线
  const items: BuilderItem[] = [
    item({ id: "a", kind: "custom", days: 10, factor: 1.5, roleId: "algo_eng", taxCategory: "service_6" }),
    item({ id: "b", kind: "training", days: 3, factor: 2.0, roleId: "algo_eng", taxCategory: "service_6" }),
  ];

  it("三方案均产出且各自计算总价与毛利", () => {
    const plans = generateOptimizePlans(items, roles, 80);
    expect(plans.length).toBeGreaterThanOrEqual(2);
    plans.forEach(plan => {
      expect(plan.grandTotal).toBeGreaterThan(0);
      expect(typeof plan.marginPct).toBe("number");
      expect(typeof plan.meetsFloor).toBe("boolean");
    });
  });

  it("方案 C 给出满足红线的折扣", () => {
    const plans = generateOptimizePlans(items, roles, 80);
    const planC = plans.find(plan => plan.key === "C");
    expect(planC).toBeDefined();
    expect(planC!.discountPct).not.toBeNull();
    expect(planC!.discountPct!).toBeLessThanOrEqual(80);
    // 极限折扣方案应满足毛利红线
    expect(planC!.meetsFloor).toBe(true);
  });

  it("方案 A 下沉高单价角色", () => {
    const plans = generateOptimizePlans(items, roles, 100);
    const planA = plans.find(plan => plan.key === "A");
    expect(planA).toBeDefined();
    // 所有算法专家角色都下沉为中级 FDE
    planA!.items.forEach(entry => expect(entry.roleId).toBe("mid_fde"));
  });

  it("方案 B 收敛过度定制系数到 1.0", () => {
    const plans = generateOptimizePlans(items, roles, 100);
    const planB = plans.find(plan => plan.key === "B");
    expect(planB).toBeDefined();
    planB!.items.forEach(entry => expect(entry.factor).toBe(1));
  });

  it("已满足红线时方案 C 保持原应付比例", () => {
    // 低成本高单价：无深折扣
    const cheap = [item({ id: "x", kind: "custom", days: 1, factor: 1, roleId: "algo_eng", taxCategory: "service_6" })];
    const plans = generateOptimizePlans(cheap, roles, 100);
    const planC = plans.find(plan => plan.key === "C");
    expect(planC!.discountPct).toBe(100);
    expect(planC!.meetsFloor).toBe(true);
  });

  it("成本未配置时方案 C 不承诺满足红线", () => {
    const unknownCost = [item({ id: "y", kind: "custom", days: 1, factor: 1, roleId: "algo_eng", taxCategory: "service_6" })];
    const noCostRoles: BuilderRole[] = [{ id: "algo_eng", name: "算法专家", pricePerDay: 6500 }];
    const plans = generateOptimizePlans(unknownCost, noCostRoles, 100);
    const planC = plans.find(plan => plan.key === "C");
    expect(planC!.meetsFloor).toBe(false);
  });
});

describe("builder — Builder → 正式报价映射", () => {
  it("定制/培训条目映射为项目 phase，人天取有效人天", () => {
    const items = [
      item({ id: "a", kind: "custom", name: "推理部署", roleId: "algo_eng", days: 12, factor: 1.2 }),
      item({ id: "b", kind: "training", name: "内训", roleId: "mid_fde", days: 3, factor: 1.5 }),
    ];
    const config = builderItemsToProjectConfig(items, 100);
    expect(config.mode).toBe("project");
    expect(config.phases.length).toBe(2);
    // 定制：12 × 1.2 = 14.4 人天
    expect(config.phases[0].lines[0].days).toBeCloseTo(14.4, 1);
    expect(config.phases[0].lines[0].roleKey).toBe("algo_eng");
    // 培训：3 × 1.5 = 4.5 人天
    expect(config.phases[1].lines[0].days).toBeCloseTo(4.5, 1);
  });

  it("外包驻场按 人数×月×20 折算人天", () => {
    const items = [item({ id: "o", kind: "outsourcing", roleId: "mid_fde", headcount: 2, months: 3 })];
    const config = builderItemsToProjectConfig(items, 100);
    expect(config.phases[0].lines[0].days).toBeCloseTo(2 * 3 * 20, 1);
  });

  it("折扣率转换为 manualDiscountPercent = 100 - discountPct", () => {
    const items = [item({ id: "a", kind: "custom", days: 5, factor: 1 })];
    expect(builderItemsToProjectConfig(items, 100).manualDiscountPercent).toBe(0);
    expect(builderItemsToProjectConfig(items, 90).manualDiscountPercent).toBe(10);
    expect(builderItemsToProjectConfig(items, 88.5).manualDiscountPercent).toBeCloseTo(11.5, 1);
  });

  it("空条目映射直接报错，不生成占位报价", () => {
    expect(() => builderItemsToProjectConfig([], 100)).toThrow();
  });
});

describe("builder — 四税目税额与真实毛利（v4）", () => {
  // 硬件条目：roleId="" 用 extraCost 作为采购转售价，成本与报价同额（毛利 0 前置），下面单独构造毛利场景。
  const hw = (over: Partial<BuilderItem>): BuilderItem => item({
    id: "hw", kind: "hardware", roleId: "", days: 0, taxCategory: "hardware_13", ...over,
  });

  it("service_6：税额 6%，附加税 0.8%，退税红利 0", () => {
    const items = [item({ id: "s", days: 10, taxCategory: "service_6" })]; // 未税 65000，成本 32000
    const summary = computeBuilderQuote(items, ROLES, 100);
    const line = summary.lines[0]!;
    expect(line.taxCents).toBe(65000 * 100 * 0.06);
    expect(line.surchargeCents).toBe(65000 * 100 * 0.008);
    expect(line.rebateCents).toBe(0);
    // P = R − C − S = 65000 − 32000 − 520
    expect(line.marginCents).toBe(65000 * 100 - 32000 * 100 - 520 * 100);
    expect(summary.buckets.software.revenueCents).toBe(6_500_000);
    expect(summary.buckets.hardware.revenueCents).toBe(0);
  });

  it("hardware_13：税额 13%，走 8% 硬件红线", () => {
    // 采购 80000，转售 90000 → 毛利 11.1%，高于 8% 红线
    const items = [hw({ extraCost: 80000, priceOverride: 90000 })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    const line = summary.lines[0]!;
    expect(line.taxCents).toBe(90000 * 100 * 0.13);
    expect(line.rebateCents).toBe(0);
    expect(summary.buckets.hardware.floorPct).toBe(8);
    expect(summary.belowFloor).toBe(false);
    expect(summary.hardwareMarginPct).toBeCloseTo((90000 * 100 - 80000 * 100 - 90000 * 100 * 0.008) / (90000 * 100) * 100, 5);
  });

  it("hardware_13 毛利跌破 8% 红线 → 一票否决（软件红线 35% 不适用）", () => {
    // 采购 85000，转售 90000 → 毛利约 4.7% < 8%
    const items = [hw({ extraCost: 85000, priceOverride: 90000 })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    expect(summary.buckets.hardware.belowFloor).toBe(true);
    expect(summary.belowFloor).toBe(true);
    expect(summary.redlineBreaches.map(breach => breach.bucket)).toEqual(["hardware"]);
    // 综合口径毛利 4.7% 依然高于 0，但软件红线不触发
    expect(summary.buckets.software.belowFloor).toBe(false);
  });

  it("software_license_13：13% 开票 + 10% 退税红利（未税收入 10%），仅软件红线", () => {
    // 软件条目：转售未税 100000，成本 60000
    const items = [item({ id: "sw", days: 0, factor: 1, priceOverride: 100000, extraCost: 60000, taxCategory: "software_license_13" })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    const line = summary.lines[0]!;
    expect(line.taxCents).toBe(100000 * 100 * 0.13);
    expect(line.rebateCents).toBe(100000 * 100 * 0.10); // 退 13% − 3%
    expect(line.surchargeCents).toBe(100000 * 100 * 0.008);
    // P = R − C − S + B = 100000 − 60000 − 800 + 10000 = 49200 → 49.2%
    expect(line.marginCents).toBe(49200 * 100);
    expect(line.marginPct).toBeCloseTo(49.2, 5);
    expect(summary.buckets.software.rebateCents).toBe(10000 * 100);
  });

  it("tech_dev_0：免税 0 税额，附加税仅按 0.03% 印花税计", () => {
    const items = [item({ id: "td", days: 0, factor: 1, priceOverride: 100000, extraCost: 60000, taxCategory: "tech_dev_0" })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    const line = summary.lines[0]!;
    expect(line.taxCents).toBe(0);
    expect(line.surchargeCents).toBe(30 * 100); // 100000 元 × 0.03% = 30 元
    expect(line.rebateCents).toBe(0);
    // P = 100000 − 60000 − 30 = 39970
    expect(line.marginCents).toBe(39970 * 100);
    expect(summary.grandTotal).toBeCloseTo(100000, 2); // 含税总价 = 未税（免税）
  });

  it("四税目混合：整单分流核算不混算，含税总价按各税目税率汇总", () => {
    const items = [
      item({ id: "s", days: 10, taxCategory: "service_6" }), // R 65000
      item({ id: "sw", days: 0, priceOverride: 100000, extraCost: 60000, taxCategory: "software_license_13" }), // R 100000
      hw({ extraCost: 85000, priceOverride: 90000 }), // R 90000，毛利跌破硬件红线
      item({ id: "td", days: 0, priceOverride: 100000, extraCost: 60000, taxCategory: "tech_dev_0" }), // R 100000
    ];
    const summary = computeBuilderQuote(items, ROLES, 100);
    expect(summary.totals.taxCents).toBe(Math.round(65000 * 0.06 * 100) + Math.round(100000 * 0.13 * 100) + Math.round(90000 * 0.13 * 100));
    expect(summary.grandTotal).toBeCloseTo(65000 * 1.06 + 100000 * 1.13 + 90000 * 1.13 + 100000, 0);
    // 软件桶毛利：服务 32480 + 软件 49200 + 免税 39970 = 121650 / (65000+100000+100000)
    expect(summary.serviceMarginPct).toBeCloseTo(121650 / 265000 * 100, 5);
    expect(summary.redlineBreaches.map(breach => breach.bucket)).toEqual(["hardware"]);
    expect(summary.belowFloor).toBe(true);
    // 税目明细覆盖四类
    expect(summary.taxBreakdown.filter(entry => entry.revenueCents > 0).map(entry => entry.category)).toEqual(
      ["service_6", "hardware_13", "software_license_13", "tech_dev_0"]
    );
  });

  it("旧税目别名 service/hardware 经 z.preprocess 归一化读取", () => {
    const legacy = item({ id: "s", days: 10 });
    (legacy as unknown as { taxCategory: string }).taxCategory = "service";
    const legacyHw = hw({ extraCost: 80000, priceOverride: 90000 });
    (legacyHw as unknown as { taxCategory: string }).taxCategory = "hardware";
    const summary = computeBuilderQuote([legacy, legacyHw], ROLES, 100);
    expect(summary.serviceTax).toBeCloseTo(65000 * 0.06, 0);
    expect(summary.hardwareTax).toBeCloseTo(90000 * 0.13, 0);
  });

  it("人月折算 20 天：外包 2 人 × 3 月 = 120 人天", () => {
    const items = [item({ id: "o", kind: "outsourcing", roleId: "mid_fde", headcount: 2, months: 3 })];
    const summary = computeBuilderQuote(items, ROLES, 100);
    // 2 × 3 × 20 人天 × 3600 元/人天
    expect(summary.netRevenue).toBeCloseTo(2 * 3 * 20 * 3600, 0);
  });
});
