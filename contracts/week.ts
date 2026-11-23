/**
 * 周报周期口径（前后端共用）。
 *
 * 产品语义：一个周期为北京时间（Asia/Shanghai，UTC+8，无夏令时）周一 00:00
 * 至下周一 00:00。接口里的 weekStart 统一使用周期起始的那个周一日期，
 * 格式为 YYYY-MM-DD。未来周（起始日晚于当前周起始日）不允许生成周报。
 */

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_START_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type WeekPeriodStatus = "past" | "current" | "future";

export interface WeekStartParts {
  year: number;
  month: number;
  day: number;
  /** 1 = 周一, 7 = 周日 */
  weekday: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** 将任意时刻转为北京时间的日历日期与星期。 */
export function beijingDateParts(date: Date): WeekStartParts {
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  if (Number.isNaN(shifted.getTime())) {
    throw new RangeError("Invalid date");
  }
  const day = shifted.getUTCDay();
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: day === 0 ? 7 : day,
  };
}

/** 解析 YYYY-MM-DD；不是真实日历日期时返回 null。 */
export function parseWeekStart(value: string): { date: Date; parts: WeekStartParts } | null {
  if (!WEEK_START_PATTERN.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  return { date, parts: { year, month, day, weekday } };
}

/** 给定时刻所属周期的周一（北京时间），格式 YYYY-MM-DD。 */
export function getBeijingWeekStart(date: Date = new Date()): string {
  const parts = beijingDateParts(date);
  const mondayOffsetDays = parts.weekday - 1;
  const dateUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) - mondayOffsetDays * DAY_MS);
  return formatUtcDate(dateUtc);
}

/** 周期起始日必须是周一。 */
export function isMondayWeekStart(value: string): boolean {
  const parsed = parseWeekStart(value);
  return parsed?.parts.weekday === 1;
}

/** 平移若干周；输入非法时返回 null。 */
export function shiftWeekStart(value: string, weeks: number): string | null {
  const parsed = parseWeekStart(value);
  if (!parsed) return null;
  const shifted = new Date(parsed.date.getTime() + weeks * 7 * DAY_MS);
  return formatUtcDate(shifted);
}

/**
 * 相对当前北京时间判断周期状态。
 * 未来周指周期起始日晚于当前周起始日（本周内仍可生成，历史周可补生成）。
 */
export function classifyWeekStart(value: string, now: Date = new Date()): WeekPeriodStatus | null {
  if (!parseWeekStart(value)) return null;
  const currentWeekStart = getBeijingWeekStart(now);
  if (value < currentWeekStart) return "past";
  if (value > currentWeekStart) return "future";
  return "current";
}

export function isFutureWeekStart(value: string, now: Date = new Date()): boolean {
  return classifyWeekStart(value, now) === "future";
}

/** 北京时间周一 00:00 对应的 epoch 毫秒；输入非法时返回 null。 */
export function weekStartEpochMs(value: string): number | null {
  const parsed = parseWeekStart(value);
  if (!parsed) return null;
  return Date.UTC(parsed.parts.year, parsed.parts.month - 1, parsed.parts.day) - BEIJING_OFFSET_MS;
}

/** 周报展示用周期标签，例如 "3/2 - 3/8"。 */
export function formatWeekRangeLabel(value: string): string | null {
  const parsed = parseWeekStart(value);
  if (!parsed) return null;
  const end = new Date(parsed.date.getTime() + 6 * DAY_MS);
  return `${parsed.parts.month}/${parsed.parts.day} - ${end.getUTCMonth() + 1}/${end.getUTCDate()}`;
}

/** 原周报页的周序号算法，改用北京时间周期起始日做纯日期计算。 */
export function weekNumberForWeekStart(value: string): number {
  const parsed = parseWeekStart(value);
  if (!parsed) return 0;
  const yearStart = new Date(Date.UTC(parsed.parts.year, 0, 1));
  const diff = parsed.date.getTime() - yearStart.getTime();
  return Math.ceil((diff / DAY_MS + yearStart.getUTCDay() + 1) / 7);
}
