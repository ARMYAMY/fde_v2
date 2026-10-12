import { describe, expect, it } from "vitest";
import { calculatePhaseProgress, calculatePhaseStatus, projectPlanSummary } from "./projectPlan";

describe("project plan calculations", () => {
  it("derives phase progress from non-cancelled tasks", () => {
    expect(calculatePhaseProgress([
      { status: "done", progress: 25 },
      { status: "in_progress", progress: 50 },
      { status: "cancelled", progress: 0 },
    ])).toBe(75);
  });

  it("surfaces blocked phases before normal progress", () => {
    expect(calculatePhaseStatus([
      { status: "done", progress: 100 },
      { status: "blocked", progress: 40 },
    ])).toBe("blocked");
  });

  it("summarizes overdue and unassigned work", () => {
    expect(projectPlanSummary([
      {
        title: "需求确认",
        status: "in_progress",
        tasks: [
          { status: "done", progress: 100, ownerUserId: 1, plannedEndDate: "2026-10-10" },
          { status: "not_started", progress: 0, ownerUserId: null, plannedEndDate: "2026-10-11" },
        ],
      },
    ], "2026-10-12")).toEqual({
      total: 2,
      completed: 1,
      overdue: 1,
      unassigned: 1,
      overallProgress: 50,
      currentPhase: "需求确认",
    });
  });
});
