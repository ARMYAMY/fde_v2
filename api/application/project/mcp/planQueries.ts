import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { listProjectPlanInput, projectPlanWindowInput, type ProjectPlanQuery } from "@contracts/projectMcpPlan";
import { readProjectMcpPlan } from "@db/repositories/project/projectMcpPlan";
import { localPlanDate } from "../../../../domain/project/planTiming";
import {
  barTasks, ganttRows, intersects, plannedPeriod, planGroups, taskSchedule,
} from "../../../../domain/project/projectMcpPlan";
import { assertProjectPlanEnabled, assertProjectSpaceEnabled } from "../../../services/featureFlags";
import {
  calculatePhaseProgress, calculatePhaseStatus, effectiveTaskProgress, projectPlanSummary,
} from "../../../services/projectPlan";
import type { McpTool } from "../../mcp/tool";

type Snapshot = NonNullable<ReturnType<typeof readProjectMcpPlan>>;

function preparePlan(data: Snapshot, input: ProjectPlanQuery, asOfDate: string) {
  // Match projectPlan.list: a dangling or foreign parent is not a live phase.
  const phases = data.items.filter(item => item.itemType === "phase");
  const phaseIds = new Set(phases.map(phase => phase.id));
  const tasks = data.items
    .filter(item => item.itemType === "task" && (item.parentId === null || phaseIds.has(item.parentId)))
    .map(item => ({
      id: item.id, code: item.code, title: item.title, status: item.status, parentId: item.parentId,
      progress: item.progress, ownerUserId: item.ownerUserId, ...taskSchedule(item, asOfDate),
    }));
  const { groups, unlinked } = planGroups(data.requirements, tasks, data.links, input.stage);
  return {
    project: { ...data.project, isBlocked: data.project.isBlocked === 1, asOfDate },
    phases, tasks, groups, unlinked,
  };
}

type Plan = ReturnType<typeof preparePlan>;
type Task = Plan["tasks"][number];
type Row = Plan["groups"][number]["rows"][number];

function taskFields(task: Task) {
  return {
    id: task.id, code: task.code, title: task.title, status: task.status,
    progress: effectiveTaskProgress(task), phaseId: task.parentId,
    plannedStartDate: task.plannedStartDate, plannedEndDate: task.plannedEndDate,
    scheduled: task.scheduled, invalidSchedule: task.invalidSchedule, overdue: task.overdue,
  };
}

function requirementFields({ req, tasks, startDate, endDate }: Row) {
  const cancelled = tasks.length > 0 && tasks.every(t => t.status === "cancelled");
  return {
    ...req, startDate, endDate, taskIds: tasks.map(task => task.id),
    status: cancelled ? "cancelled" : calculatePhaseStatus(tasks),
  };
}

function uniqueTasks(tasks: Task[]) {
  return [...new Map(tasks.map(task => [task.id, task])).values()];
}

function gantt(plan: Plan, input: ProjectPlanQuery) {
  const rows = ganttRows(plan.groups, input);
  return {
    ...plan.project, rows: rows.map(requirementFields),
    tasks: uniqueTasks(rows.flatMap(row => row.tasks)).map(taskFields),
  };
}

// User-defined plan phases drive projectPlan.list's currentPhase. They are
// distinct from the project's stageName and the seven fixed requirement groups.
function planPhases(plan: Plan) {
  const byParent = new Map<number | null, Task[]>();
  for (const task of plan.tasks) {
    const children = byParent.get(task.parentId) ?? [];
    children.push(task);
    byParent.set(task.parentId, children);
  }
  const phases = plan.phases.map(phase => {
    const tasks = byParent.get(phase.id) ?? [];
    return {
      id: phase.id, title: phase.title, status: calculatePhaseStatus(tasks, phase.status),
      plannedStartDate: phase.plannedStartDate, plannedEndDate: phase.plannedEndDate, tasks,
    };
  });
  const unassigned = byParent.get(null) ?? [];
  const current = projectPlanSummary([
    ...phases,
    ...(unassigned.length ? [{ title: "未分阶段", status: "in_progress", tasks: unassigned }] : []),
  ], plan.project.asOfDate);
  return { phases, currentPhase: current.currentPhase };
}

function taskCounts(tasks: Task[], today: string) {
  const { total, completed, overdue, unassigned, overallProgress } = projectPlanSummary(
    [{ title: "", status: "in_progress", tasks }], today
  );
  return {
    total, completed, overdue, unassigned, overallProgress,
    notStarted: tasks.filter(task => task.status === "not_started").length,
    inProgress: tasks.filter(task => task.status === "in_progress").length,
    blocked: tasks.filter(task => task.status === "blocked").length,
    cancelled: tasks.filter(task => task.status === "cancelled").length,
    unscheduled: tasks.filter(task => !task.scheduled && task.status !== "cancelled").length,
  };
}

function summarize(plan: Plan, input: ProjectPlanQuery) {
  const inWindow = (task: Task) => intersects(task.plannedStartDate, task.plannedEndDate, input);
  const stages = plan.groups.map(({ stage, rows }) => {
    // A window selects work, but finishing one task in that window does not
    // complete a requirement whose other work is still open.
    const selected = input.startDate || input.endDate
      ? rows.filter(row => barTasks(row.tasks).some(inWindow)) : rows;
    const requirements = selected.map(requirementFields);
    const completedRequirements = requirements.filter(row => row.status === "done").length;
    const requirementCount = requirements.length;
    // Count cancelled tasks separately, without widening a live requirement's dates.
    const tasks = uniqueTasks(rows.flatMap(row => row.tasks.filter(inWindow)));
    const period = plannedPeriod(selected.flatMap(row => barTasks(row.tasks).filter(inWindow)));
    const { total, completed, ...counts } = taskCounts(tasks, plan.project.asOfDate);
    return {
      tasks, requirements,
      summary: {
        stage, ...period, requirementCount, completedRequirements,
        requirementPercent: requirementCount ? Math.round(100 * completedRequirements / requirementCount) : 0,
        taskCount: total, completedTasks: completed, ...counts,
      },
    };
  });
  // Without a stage filter, the project also owns tasks with no valid links.
  const tasks = input.stage ? stages.flatMap(stage => stage.tasks) : plan.tasks.filter(inWindow);
  return { stages, tasks };
}

function listPlan(plan: Plan, input: ProjectPlanQuery) {
  const { stages, tasks } = summarize(plan, input);
  const { phases, currentPhase } = planPhases(plan);
  return {
    ...plan.project, currentPhase,
    stages: stages.map(({ summary, requirements }, index) => ({
      ...summary, requirements,
      // The calendar pin uses the first task on the first requirement, not the earliest bar.
      calendarStartDate: plan.groups[index].rows[0]?.tasks[0]?.plannedStartDate ?? null,
    })),
    tasks: tasks.map(taskFields),
    unlinkedTaskIds: plan.unlinked.map(task => task.id),
    phases: input.stage ? undefined : phases.map(({ tasks: children, ...phase }) => ({
      ...phase, progress: calculatePhaseProgress(children), taskIds: children.map(task => task.id),
    })),
  };
}

function progress(plan: Plan, input: ProjectPlanQuery) {
  const { stages, tasks } = summarize(plan, input);
  return {
    ...plan.project, currentPhase: planPhases(plan).currentPhase,
    summary: {
      ...taskCounts(tasks, plan.project.asOfDate),
      requirementCount: stages.reduce((n, group) => n + group.summary.requirementCount, 0),
      completedRequirements: stages.reduce((n, group) => n + group.summary.completedRequirements, 0),
    },
    stages: stages.map(group => group.summary),
    overdueTasks: tasks.filter(task => task.overdue).map(taskFields),
    unscheduledTasks: tasks.filter(task => !task.scheduled && task.status !== "cancelled").map(taskFields),
  };
}

function planTool(
  name: string, description: string, schema: z.ZodType<ProjectPlanQuery>,
  read: (plan: Plan, input: ProjectPlanQuery) => unknown
): McpTool {
  return {
    name, description, requiredScope: "project:read",
    inputSchema: { ...z.toJSONSchema(schema, { io: "input" }), type: "object" },
    async execute(user, args) {
      assertProjectSpaceEnabled();
      assertProjectPlanEnabled();
      const parsed = schema.safeParse(args);
      if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "项目、阶段或日期范围无效" });
      const input = parsed.data;
      const snapshot = readProjectMcpPlan({ id: user.id, role: user.role }, input.projectId);
      if (!snapshot) throw new TRPCError({ code: "FORBIDDEN", message: "项目不可访问" });
      return read(preparePlan(snapshot, input, localPlanDate()), input);
    },
  };
}

export const projectMcpPlanTools: readonly McpTool[] = [
  planTool("list_project_plan", "查询项目七阶段计划、需求及任务。按 taskIds 关联 tasks，scheduled 为 false 表示无有效排期。", listProjectPlanInput, listPlan),
  planTool("get_project_gantt", "按阶段返回完整需求时间条和关联任务。日期范围包含两端，只筛选相交的条，不截短排期。不传日期可见未排期需求。", projectPlanWindowInput, gantt),
  planTool("get_project_progress", "按阶段和相交日期统计任务、需求完成情况和延期清单。查询未排期任务请省略日期。按服务器本地日期判定延期。", projectPlanWindowInput, progress),
];
