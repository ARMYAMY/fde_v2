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

  it("驻场按约定周期测算，硬件不占开发工作日", () => {
    const plan = buildBuilderSchedule([
      item("驻场", 0, { kind: "outsourcing", headcount: 1, months: 2 }),
      item("服务器", 0, { kind: "hardware", roleId: "", taxCategory: "hardware_13", extraCost: 10000 }),
    ], roles, DEFAULT_TAX_CONFIG, 3);
    expect(plan.bars).toHaveLength(1);
    expect(plan.totalEffortDays).toBe(40);
    expect(plan.bars[0]).toMatchObject({ people: 1, stageDays: 40, staffingFixed: true });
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

  it("逐项人数覆盖统一默认值，时间轴按历时累加", () => {
    const plan = buildBuilderSchedule([item("设计", 10), item("开发", 20)], roles, DEFAULT_TAX_CONFIG, 2, { 设计: 1, 开发: 4 });
    expect(plan.bars[0]).toMatchObject({ people: 1, stageDays: 10, startDay: 0, staffingFixed: false });
    expect(plan.bars[1]).toMatchObject({ people: 4, stageDays: 5, startDay: 10 });
    expect(plan.spanDays).toBe(15);
    expect(plan.bars[1].leftPct).toBeCloseTo(100 * 10 / 15);
    expect(plan.bars[1].widthPct).toBeCloseTo(100 * 5 / 15);
    expect(plan.totalEffortDays).toBe(30);
  });

  it("按条目ID保留人数，删除和重排后只使用当前条目", () => {
    const a = item("a", 8), b = item("b", 6);
    const staffing = { a: 2, b: 3, removed: 20 };
    const plan = buildBuilderSchedule([b, a], roles, DEFAULT_TAX_CONFIG, 1, staffing);
    expect(plan.bars.map(bar => [bar.id, bar.people, bar.stageDays, bar.startDay])).toEqual([["b", 3, 2, 0], ["a", 2, 4, 2]]);
    expect(buildBuilderSchedule([a], roles, DEFAULT_TAX_CONFIG, 1, staffing).spanDays).toBe(4);
  });

  it("小数工作量保留精度，逐项按整工作日进位", () => {
    const plan = buildBuilderSchedule([item("a", 0.1), item("b", 0.2), item("c", 1.5)], roles, DEFAULT_TAX_CONFIG);
    expect(plan.totalEffortDays).toBe(1.8);
    expect(plan.bars.map(bar => bar.effortDays)).toEqual([0.1, 0.2, 1.5]);
    expect(plan.bars.map(bar => bar.stageDays)).toEqual([1, 1, 2]);
    expect(plan.spanDays).toBe(4);
  });

  it("驻场人数与周期取自报价约定，试算人数覆盖不压缩驻场", () => {
    const plan = buildBuilderSchedule([item("驻场", 0, { kind: "outsourcing", headcount: 50, months: 1.5 })], roles, DEFAULT_TAX_CONFIG, 20, { 驻场: 10 });
    expect(plan.totalEffortDays).toBe(1500);
    expect(plan.bars[0]).toMatchObject({ people: 50, staffingFixed: true, stageDays: 30 });
  });

  it("人数非法值按范围归一，原型属性不当作条目配置", () => {
    const plan = buildBuilderSchedule([item("zero", 8), item("decimal", 8), item("large", 80), item("constructor", 8)], roles, DEFAULT_TAX_CONFIG, 2, { zero: 0, decimal: 2.9, large: 999 });
    expect(plan.bars.map(bar => bar.people)).toEqual([1, 2, 20, 2]);
    expect(normalizeParallel(NaN)).toBe(1);
    expect(normalizeParallel(Infinity)).toBe(1);
  });

  it("空工作项返回零工期，测算保持输入明细原值", () => {
    const rows = [item("a", 3, { factor: 1.5 })];
    const before = structuredClone(rows);
    buildBuilderSchedule(rows, roles, DEFAULT_TAX_CONFIG, 1, { a: 2 });
    expect(rows).toEqual(before);
    expect(buildBuilderSchedule([], roles, DEFAULT_TAX_CONFIG)).toMatchObject({ totalEffortDays: 0, spanDays: 0, bars: [] });
  });

});
