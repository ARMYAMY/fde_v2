import { expect, it } from "vitest";
import { isBusinessDate, mergePlanDates, planDatesError } from "../../domain/project/planDates";

it.each(["2024-02-29", "2000-02-29", "2026-12-31", "0001-01-01"])("accepts real calendar date %s", value => {
  expect(isBusinessDate(value)).toBe(true);
  expect(planDatesError(value, value)).toBeNull();
});
it.each(["2026-02-29", "1900-02-29", "2026-04-31", "2026-00-01", "2026-13-01", "2026-01-00", "0000-01-01", "2026-1-01", "2026-01-01T00:00:00Z", ""])("rejects invalid date %s", value => {
  expect(isBusinessDate(value)).toBe(false);
  expect(planDatesError(value, value)).not.toBeNull();
});
it("distinguishes omitted dates from explicit clearing and validates the resulting pair", () => {
  const saved = { plannedStartDate: "2026-01-02", plannedEndDate: "2026-01-04" };
  expect(mergePlanDates(saved, { plannedEndDate: "2026-01-05" })).toEqual({ ...saved, plannedEndDate: "2026-01-05" });
  expect(mergePlanDates(saved, { plannedStartDate: null })).toEqual({ ...saved, plannedStartDate: null });
  expect(planDatesError(null, null)).toBeNull();
  expect(planDatesError("2026-01-05", "2026-01-04")).not.toBeNull();
  expect(planDatesError(null, saved.plannedEndDate)).not.toBeNull();
});
