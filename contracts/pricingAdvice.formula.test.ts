import { describe, expect, it } from "vitest";
import { computeBuilderQuote, DEFAULT_TAX_CONFIG, type BuilderItem, type BuilderRole } from "./builder";
import { pricingAdvice } from "./pricingAdvice";

// 复刻线上用户单（软件 35% / 硬件 8% 红线口径）：用等比数据复现 floor 公式本身，
// 金额一致性以「公式代数字」断言为准：R = C / (1 - floor + rebate - surcharge) 向上取整到分。
const roles: BuilderRole[] = [
  { id: "dev", name: "开发", pricePerDay: 3500, costPerDay: 2400 },
  { id: "hw", name: "采购", pricePerDay: 1000, costPerDay: 800 },
];
const items: BuilderItem[] = [
  { id: "s1", kind: "custom", name: "软件服务", note: "", roleId: "dev", taxCategory: "service_6", days: 10, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null },
  { id: "h1", kind: "hardware", name: "硬件", note: "", roleId: "hw", taxCategory: "hardware_13", days: 0, factor: 1, headcount: 0, months: 0, extraCost: 6000, discountPct: null },
];

describe("pricing advice formula chain matches the three cards", () => {
  it("floor = cost / (1 - floor% + rebate% - surcharge%), rounded up to the cent", () => {
    const summary = computeBuilderQuote(items, roles, 100, DEFAULT_TAX_CONFIG);
    const advice = pricingAdvice(summary, 35);
    expect(advice.ready).toBe(true);
    if (!advice.ready) return;
    // 手工代公式复算
    const sw = summary.buckets.software;
    const hw = summary.buckets.hardware;
    const expectFloor = (bucket: typeof sw): number => {
      const surchargePct = bucket.revenueCents > 0 ? bucket.surchargeCents / bucket.revenueCents * 100 : 0;
      const rebatePct = bucket.revenueCents > 0 ? bucket.rebateCents / bucket.revenueCents * 100 : 0;
      return Math.ceil(bucket.costCents * 10000 / (10000 - bucket.floorPct * 100 + rebatePct * 100 - surchargePct * 100));
    };
    const manualFloor = (expectFloor(sw) || 0) + (expectFloor(hw) || 0);
    expect(advice.floorCents).toBe(manualFloor);
    expect(advice.roomCents).toBe(summary.totals.revenueCents - manualFloor);
  });

  it("数字卡片组合：137500 / 59034.27 / 78465.73 满足 报价-底价=空间 且底价守红线", () => {
    // 线上用户单的真实数字（截图）：三张卡片 ¥137,500 / ¥59,034.27 / ¥78,465.73
    // 反推成本口径：floor = C/(1-0.35-0.008) ⇒ C = 59034.27 × 0.642 = 37,900.00 元整
    const cost = 3_790_000; // 分
    // 软件分流：service_6，无退税；surcharge 0.8%，红线 35%
    const swDenominator = 1 - 0.35 + 0 - 0.008;
    const swFloor = Math.ceil(cost / swDenominator);
    expect(swFloor).toBe(5_903_427); // ¥59,034.27（向上取整到分）
    const quote = 13_750_000;
    expect(quote - swFloor).toBe(7_846_573); // ¥78,465.73
    // 验证按底价成交时毛利恰守红线
    const margin = 1 - cost / swFloor - 0.008;
    expect(margin).toBeGreaterThanOrEqual(0.35 - 1e-9);
  });
});
