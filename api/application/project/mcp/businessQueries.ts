import {
  listMyTasksInput, listProjectRequirementsInput, listProjectRisksInput, unfinishedStatuses,
  type ListMyTasksInput, type ListProjectRequirementsInput, type ListProjectRisksInput,
} from "@contracts/projectMcpBusiness";
import { readMyTasks, readProjectRequirements, readProjectRisks } from "@db/repositories/project/projectMcpBusiness";
import type { ProjectActor } from "../../../../domain/project/access";
import { requirementState } from "../../../../domain/project/exportMarkdown";
import { isTaskOverdue, localPlanDate } from "../../../../domain/project/planTiming";
import { riskCounts } from "../../../../domain/project/riskStatus";
import { assertProjectPlanEnabled } from "../../../services/featureFlags";
import type { McpTool } from "../../mcp/tool";
import { projectReadTool, requireVisible } from "./readTool";

type Collaborator = { userId: number; username: string; displayName: string | null };
function people(item: { ownerUserId: number | null; ownerName: string | null }, rows: Collaborator[]) {
  return {
    owner: item.ownerUserId === null ? null : { userId: item.ownerUserId, name: item.ownerName },
    collaborators: rows.map(row => ({ userId: row.userId, name: row.displayName || row.username })),
  };
}

type Task = NonNullable<ReturnType<typeof readProjectRequirements>>["details"][number];
function taskFields(task: Task, collaborators: (Collaborator & { taskId: number })[]) {
  return {
    id: task.id, code: task.code, title: task.title, status: task.status,
    ...people(task, collaborators.filter(row => row.taskId === task.id)),
    plannedStartDate: task.plannedStartDate, plannedEndDate: task.plannedEndDate,
    blockerNote: task.blockerNote, notes: task.notes,
  };
}

function listMyTasks(actor: ProjectActor, input: ListMyTasksInput) {
  assertProjectPlanEnabled();
  const today = localPlanDate();
  const { items, nextCursor, links, collaborators } = requireVisible(readMyTasks(actor, input, today));
  return {
    items: items.map(task => ({
      ...taskFields(task, collaborators), project: task.project,
      requirements: links.filter(row => row.taskId === task.id).map(({ id, code, title }) => ({ id, code, title })),
      unfinished: unfinishedStatuses.some(status => status === task.status),
      overdue: isTaskOverdue(task, today),
    })),
    nextCursor,
  };
}

function listRequirements(actor: ProjectActor, input: ListProjectRequirementsInput) {
  assertProjectPlanEnabled();
  const { items, nextCursor, details, collaborators } = requireVisible(readProjectRequirements(actor, input));
  return {
    projectId: input.projectId,
    items: items.map(row => ({
      id: row.id, code: row.code, title: row.title, stage: row.stage,
      completion: requirementState(row.tasks), taskCount: row.tasks.length,
      tasks: input.requirementId === undefined
        ? row.shown.items.map(({ id, code, title, status }) => ({ id, code, title, status }))
        : details.map(task => taskFields(task, collaborators)),
      nextTaskCursor: row.shown.nextCursor,
    })),
    nextCursor,
  };
}

function listRisks(actor: ProjectActor, input: ListProjectRisksInput) {
  const { items, nextCursor, states, collaborators } = requireVisible(readProjectRisks(actor, input));
  return {
    projectId: input.projectId, counts: riskCounts(states),
    items: items.map(row => ({
      id: row.id, code: row.code, description: row.description, likelihood: row.likelihood,
      ...people(row, collaborators.filter(person => person.riskId === row.id)),
      status: row.status, mitigation: row.mitigation,
    })),
    nextCursor,
  };
}

export const projectMcpBusinessTools: readonly McpTool[] = [
  projectReadTool("list_my_tasks", "按项目、状态和计划截止日查询我在当前项目成员身份下负责或协作的任务，含关联需求、人员、排期、延期标志和备注。可跨项目，nextCursor 为空表示已读完。", listMyTasksInput, listMyTasks),
  projectReadTool("list_project_requirements", "按阶段和名称查询项目需求、完成情况和关联任务。指定 requirementId 可查任务明细；nextCursor 翻需求页，nextTaskCursor 翻该需求的任务页。", listProjectRequirementsInput, listRequirements),
  projectReadTool("list_project_risks", "按程度、状态和主负责人查询项目风险、人员和应对措施。counts 为整个项目的有效风险统计，不随筛选或翻页变化。nextCursor 为空表示已读完。", listProjectRisksInput, listRisks),
];
