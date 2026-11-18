/**
 * 明细工期测算：按各项投入人数折算工作日，并按报价条目顺序累加。
 * 仅用于交付排期参考，不参与报价金额计算；硬件采购不占用开发工作日。
 */
import type { BuilderItem, BuilderRole, BuilderTaxConfig } from "./builder";
import { itemEffortDays } from "./builder";
import { decimalProduct, decimalSum } from "./money";

export type ScheduleBar = {
  id: string;
  name: string;
  roleName: string;
  effortDays: number;
  people: number;
  /** 驻场人数与周期来自报价约定。 */
  staffingFixed: boolean;
  stageDays: number;
  startDay: number;
  /** 占总工期的比例（0-100，用于条宽） */
  widthPct: number;
  /** 起始偏移比例（0-100） */
  leftPct: number;
};

export type SchedulePlan = {
  parallel: number;
  totalEffortDays: number;
  spanDays: number;
  bars: ScheduleBar[];
};

/** 可分配的单项人数取 1..20 的整数；0 或非法值按 1 处理。 */
export function normalizeParallel(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(20, Math.trunc(value) || 1));
}

export function buildBuilderSchedule(
  items: BuilderItem[],
  roles: BuilderRole[],
  config: BuilderTaxConfig,
  parallelInput = 1,
  staffing: Readonly<Record<string, number>> = {},
): SchedulePlan {
  const parallel = normalizeParallel(parallelInput);
  const roleMap = new Map(roles.map(role => [role.id, role.name]));
  const rows = items.flatMap(item => {
    if (item.kind === "hardware" || item.kind === "supply") return [];
    const effortDays = itemEffortDays(item, config);
    if (effortDays <= 0) return [];
    return [{ item, effortDays }];
  });
  let startDay = 0;
  const bars = rows.map(({ item, effortDays }) => {
    const staffingFixed = item.kind === "outsourcing";
    const assignedPeople = Object.hasOwn(staffing, item.id) ? staffing[item.id] : parallel;
    const people = staffingFixed ? item.headcount : normalizeParallel(assignedPeople);
    const stageDays = Math.ceil(staffingFixed ? decimalProduct(item.months, config.daysPerMonth) : effortDays / people);
    const bar: Omit<ScheduleBar, "widthPct" | "leftPct"> = {
      id: item.id,
      name: item.name,
      roleName: roleMap.get(item.roleId) ?? "待选角色",
      effortDays,
      people,
      staffingFixed,
      stageDays,
      startDay,
    };
    startDay += stageDays;
    return bar;
  });
  const spanDays = startDay;
  const totalEffortDays = decimalSum(...rows.map(row => row.effortDays));
  return {
    parallel,
    totalEffortDays,
    spanDays,
    bars: bars.map(bar => ({
      ...bar,
      widthPct: spanDays > 0 ? (bar.stageDays / spanDays) * 100 : 0,
      leftPct: spanDays > 0 ? (bar.startDay / spanDays) * 100 : 0,
    })),
  };
}
