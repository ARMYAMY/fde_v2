import { describe, expect, it } from "vitest";
import { DEFAULT_TAX_CONFIG, type BuilderItem } from "./builder";
import { buildBuilderSchedule, normalizeParallel } from "./builderSchedule";

const roles = [
  { id: "architect", name: "解决方案架构师", pricePerDay: 2000, costPerDay: 1000 },
  { id: "developer", name: "开发工程师", pricePerDay: 1200, costPerDay: 500 },
];
const item = (id: string, days: number, patch: Partial<BuilderItem> = {}): BuilderItem => ({
  id, kind: "custom", name: id, note: "", roleId: "developer", taxCategory: "service_6",
  days, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, ...patch,
});

describe("builderSchedule — 明细排期参考", () => {
  it("按并行人数折算工作日并顺序累加起始日", () => {
    const plan = buildBuilderSchedule([item("设计", 10, { roleId: "architect" }), item("开发", 20)], roles, DEFAULT_TAX_CONFIG, 2);
    expect(plan.spanDays).toBe(15);
    expect(plan.totalEffortDays).toBe(30);
    expect(plan.bars[0]).toMatchObject({ stageDays: 5, startDay: 0, leftPct: 0, roleName: "解决方案架构师" });
    expect(plan.bars[1]).toMatchObject({ stageDays: 10, startDay: 5 });
  });

  it("驻场按人月折算，硬件不占开发工作日", () => {
    const plan = buildBuilderSchedule([
      item("驻场", 0, { kind: "outsourcing", headcount: 1, months: 2 }),
      item("服务器", 0, { kind: "hardware", roleId: "", taxCategory: "hardware_13", extraCost: 10000 }),
    ], roles, DEFAULT_TAX_CONFIG, 3);
    expect(plan.bars).toHaveLength(1);
    expect(plan.totalEffortDays).toBe(40);
    expect(plan.bars[0].stageDays).toBe(Math.ceil(40 / 3));
    expect(plan.spanDays).toBe(plan.bars[0].stageDays);
  });

  it("并行人数限制在 1..20，零工作量条目不出现在排期", () => {
    expect(normalizeParallel(0)).toBe(1);
    expect(normalizeParallel(99)).toBe(20);
    expect(normalizeParallel(2.9)).toBe(2);
    const plan = buildBuilderSchedule([item("空项", 0), item("正常", 8)], roles, DEFAULT_TAX_CONFIG, 0);
    expect(plan.parallel).toBe(1);
    expect(plan.bars).toHaveLength(1);
    expect(plan.bars[0].widthPct).toBe(100);
  });
});
