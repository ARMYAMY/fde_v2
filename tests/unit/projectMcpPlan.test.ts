import { describe, expect, it } from "vitest";
import { listProjectPlanInput, projectPlanWindowInput } from "../../contracts/projectMcpPlan";
import type { RequirementStage } from "../../contracts/requirementStage";
import { localPlanDate } from "../../domain/project/planTiming";
import {
  ganttRows, intersects, planGroups, plannedPeriod, taskSchedule,
} from "../../domain/project/projectMcpPlan";

const requirement = (id: number, code: string, stage: RequirementStage = "程序开发") =>
  ({ id, code: "REQ-" + code, title: "需求" + id, stage });

const task = (id: number, start: string | null, end: string | null = start, status = "in_progress") =>
  ({ id, plannedStartDate: start, plannedEndDate: end, status });

describe("project MCP calendar dates", () => {
  it("accepts real inclusive dates and only the filters declared by each tool", () => {
    const query = { projectId: 1, stage: "部署上线" };
    const window = { ...query, startDate: "2028-02-29", endDate: "2028-02-29" };
    expect(projectPlanWindowInput.parse(window)).toEqual(window);
    expect(listProjectPlanInput.safeParse(window).success).toBe(false);
    for (const patch of [
      { startDate: "2027-02-29" }, { endDate: "2028-02-28" },
      { endDate: "2028-03-01T00:00:00Z" }, { stage: "未分阶段" }, { userId: 2 },
    ]) expect(projectPlanWindowInput.safeParse({ ...window, ...patch }).success).toBe(false);
  });

  it("uses the server's local day and excludes done or cancelled work from overdue", () => {
    const now = new Date("2028-02-29T16:00:00Z");
    now.getTimezoneOffset = () => -480;
    const today = localPlanDate(now);
    expect(today).toBe("2028-03-01");
    const past = task(1, "2028-02-29");
    expect(taskSchedule(task(2, today), today).overdue).toBe(false);
    for (const status of ["not_started", "in_progress", "blocked"])
      expect(taskSchedule({ ...past, status }, today).overdue).toBe(true);
    for (const status of ["done", "cancelled"])
      expect(taskSchedule({ ...past, status }, today)).toMatchObject({ scheduled: true, overdue: false });
  });

  it("distinguishes an empty schedule from invalid legacy dates without exposing a false range", () => {
    const invalid = [
      task(1, null, "2026-02-01"), task(2, "2026-02-01", null),
      task(3, "2026-02-30", "2026-03-01"), task(4, "2026-02-03", "2026-02-02"),
    ];
    const empty = {
      plannedStartDate: null, plannedEndDate: null, scheduled: false, invalidSchedule: false, overdue: false,
    };
    expect(taskSchedule(task(5, null), "2026-03-02")).toEqual(empty);
    for (const row of invalid)
      expect(taskSchedule(row, "2026-03-02")).toEqual({ ...empty, invalidSchedule: true });
    expect(plannedPeriod(invalid)).toEqual({ startDate: null, endDate: null });
  });
});

describe("project MCP stage groups and Gantt bars", () => {
  it("matches #392 within each stage, including numeric code ties, cancelled and unscheduled bars", () => {
    // Use the same inverted ID/code order as the workbench's public planning test.
    const requirements = [
      ...["020", "030", "1000", "99", "041", "100", "002"].map((code, i) => requirement(i + 1, code)),
      requirement(8, "005", "软件测试"),
    ];
    const tasks = [
      task(1, "2026-12-09"), task(2, "2026-11-25", "2026-11-26", "cancelled"),
      task(3, "2026-12-07", "2026-12-08"), task(4, "2026-12-01"),
      task(5, "2026-12-01", "2026-12-02"), task(6, "2026-12-01", "2026-12-02"),
      task(7, "2026-12-02", "2026-12-03", "cancelled"), task(8, "2026-02-30", "2026-03-01"),
      task(9, "2026-11-30"),
    ];
    const links = [1, 1, 2, 2, 3, 4, 5, 6, 8].map((requirementId, i) => ({ requirementId, taskId: i + 1 }));
    const { groups } = planGroups(requirements, tasks, links);
    expect(groups.map(group => group.stage)).toEqual([
      "产品定位", "需求分析", "原型设计", "程序开发", "软件测试", "部署上线", "持续迭代",
    ]);
    const bars = ganttRows(groups, {});
    expect(bars.map(row => row.req.id)).toEqual([4, 3, 2, 5, 1, 7, 6, 8]);
    expect(bars[3]).toMatchObject({ startDate: "2026-12-02", endDate: "2026-12-03" });
    expect(bars[4]).toMatchObject({ startDate: "2026-12-09", endDate: "2026-12-09" });
    expect(groups[3].rows.map(row => row.req.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    // Neither task intersects this day, but the whole requirement spans it.
    const middle = ganttRows(groups, { startDate: "2026-12-04", endDate: "2026-12-04" });
    expect(middle).toHaveLength(1);
    expect(middle[0]).toMatchObject({ req: { id: 2 }, startDate: "2026-12-01", endDate: "2026-12-08" });
    expect(middle[0].tasks.map(t => t.id)).toEqual([3, 4]);
    expect(ganttRows(groups, { startDate: "2026-12-08" }).map(row => row.req.id)).toEqual([2, 1]);
    expect(ganttRows(groups, { endDate: "2026-11-30" }).map(row => row.req.id)).toEqual([8]);
    expect(intersects(null, null, { startDate: "2026-12-01" })).toBe(false);
  });

  it("keeps each historical association, ignores missing endpoints and scopes unlinked tasks to the full plan", () => {
    const requirements = [requirement(1, "001"), requirement(2, "002", "软件测试")];
    const tasks = [task(1, null), task(2, null)];
    const links = [
      { taskId: 1, requirementId: 1 }, { taskId: 1, requirementId: 2 },
      { taskId: 2, requirementId: 99 }, { taskId: 99, requirementId: 1 },
    ];
    const full = planGroups(requirements, tasks, links);
    expect(ganttRows(full.groups, {}).map(row => row.tasks.map(t => t.id))).toEqual([[1], [1]]);
    expect(full.unlinked.map(t => t.id)).toEqual([2]);
    const filtered = planGroups(requirements, tasks, links, "软件测试");
    expect(filtered.groups.map(group => group.stage)).toEqual(["软件测试"]);
    expect(ganttRows(filtered.groups, {}).map(row => row.req.id)).toEqual([2]);
    expect(filtered.unlinked).toEqual([]);
  });
});
