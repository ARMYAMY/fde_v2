/** Calendar dates, never instants. Keep YYYY-MM-DD unchanged across time zones. */
export type PlanDates = { plannedStartDate: string | null; plannedEndDate: string | null };
export function isBusinessDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}
export function planDatesError(start: string | null | undefined, end: string | null | undefined): string | null {
  if (start == null && end == null) return null;
  if (start == null || end == null) return "请同时填写开始和结束日期，或同时清空";
  if (!isBusinessDate(start) || !isBusinessDate(end)) return "请输入真实有效的日期（YYYY-MM-DD）";
  return start > end ? "结束日期不能早于开始日期" : null;
}
export function mergePlanDates(current: Partial<PlanDates>, patch: Partial<PlanDates>): PlanDates {
  return {
    plannedStartDate: patch.plannedStartDate === undefined ? current.plannedStartDate ?? null : patch.plannedStartDate,
    plannedEndDate: patch.plannedEndDate === undefined ? current.plannedEndDate ?? null : patch.plannedEndDate,
  };
}
