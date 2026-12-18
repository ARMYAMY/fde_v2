import { TRPCError } from "@trpc/server";
import { mergePlanDates, planDatesError, type PlanDates } from "../../../domain/project/planDates";

export function validatedPlanDates(patch: Partial<PlanDates>, current: Partial<PlanDates> = {}): PlanDates {
  const dates = mergePlanDates(current, patch);
  const error = planDatesError(dates.plannedStartDate, dates.plannedEndDate);
  if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
  return dates;
}
