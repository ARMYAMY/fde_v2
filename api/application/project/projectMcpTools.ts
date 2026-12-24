import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  getProjectInput, listProjectsInput, listProjectTasksInput,
  type ListProjectsInput, type ListProjectTasksInput,
} from "@contracts/projectMcp";
import { readMcpProjects, readMcpTasks } from "@db/repositories/project/projectMcp";
import type { ProjectActor } from "../../../domain/project/access";
import { assertProjectPlanEnabled, assertProjectSpaceEnabled } from "../../services/featureFlags";
import type { McpTool } from "../mcp/tool";
import { readProjectOverview } from "./readProject";

function projectReadTool<Input>(
  name: string,
  description: string,
  schema: z.ZodType<Input>,
  read: (actor: ProjectActor, input: Input) => unknown
): McpTool {
  return {
    name, description,
    requiredScope: "project:read",
    inputSchema: { ...z.toJSONSchema(schema, { io: "input" }), type: "object" },
    async execute(user, args) {
      assertProjectSpaceEnabled();
      const parsed = schema.safeParse(args);
      if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "项目查询参数无效" });
      return read({ id: user.id, role: user.role }, parsed.data);
    },
  };
}

function requireVisible<T>(value: T | null): T {
  if (value === null) throw new TRPCError({ code: "FORBIDDEN", message: "项目不可访问" });
  return value;
}

function person(row: { userId: number; username: string; displayName: string | null }) {
  return { userId: row.userId, name: row.displayName || row.username };
}

type ProjectRow = ReturnType<typeof readMcpProjects>["items"][number];

// The overview also includes permissions, history and internal project state.
// Keep the same explicit public fields for both discovery and detail.
function projectFields(
  project: Omit<ProjectRow, "stageName" | "ownerName">,
  stageName: string | null,
  ownerName: string,
  members: Parameters<typeof person>[0][]
) {
  return {
    id: project.id, code: project.code, name: project.name,
    stageId: project.stageId, stageName,
    status: project.status, isBlocked: project.isBlocked === 1,
    owner: { userId: project.ownerUserId, name: ownerName },
    members: members.map(person),
  };
}

function listProjects(actor: ProjectActor, input: ListProjectsInput) {
  const { items, members, nextCursor } = readMcpProjects(actor, input);
  return {
    items: items.map(row => projectFields(
      row, row.stageName, row.ownerName, members.filter(member => member.projectId === row.id)
    )),
    nextCursor,
  };
}

async function getProject(actor: ProjectActor, { projectId }: z.output<typeof getProjectInput>) {
  const detail = requireVisible(await readProjectOverview(actor, projectId));
  const { project, counts } = detail;
  return {
    ...projectFields(project, detail.stageName, detail.ownerName, detail.members),
    background: project.background, objective: project.objective,
    scope: project.scope, acceptance: project.acceptance,
    currentSituation: project.currentSituation,
    counts: {
      actionItems: counts.actionItems, projectTasks: counts.projectTasks,
      milestones: counts.milestones, weeklyProgress: counts.weeklyProgress,
      pendingAiCandidates: counts.pendingAiCandidates, openRisks: counts.openRisks,
    },
  };
}

function listTasks(actor: ProjectActor, input: ListProjectTasksInput) {
  assertProjectPlanEnabled();
  const { items, links, collaborators, nextCursor } = requireVisible(readMcpTasks(actor, input));
  return {
    projectId: input.projectId,
    items: items.map(task => ({
      id: task.id, code: task.code, title: task.title, status: task.status,
      requirements: links.filter(link => link.taskId === task.id)
        .map(({ id, code, title }) => ({ id, code, title })),
      owner: task.ownerUserId === null ? null : { userId: task.ownerUserId, name: task.ownerName },
      collaborators: collaborators.filter(row => row.taskId === task.id).map(person),
      plannedStartDate: task.plannedStartDate, plannedEndDate: task.plannedEndDate,
      blockerNote: task.blockerNote, notes: task.notes,
    })),
    nextCursor,
  };
}

export const projectMcpTools: readonly McpTool[] = [
  projectReadTool("list_projects", "按名称或编号搜索全部可读项目或本人参与的项目，返回阶段、状态和人员。nextCursor 为空表示已读完。", listProjectsInput, listProjects),
  projectReadTool("get_project", "查询指定项目的概况、背景、目标、范围、完成标准、人员和业务统计。", getProjectInput, getProject),
  projectReadTool("list_project_tasks", "按状态查询单个项目的任务、关联需求、负责人、协作人、排期和备注。nextCursor 为空表示已读完。", listProjectTasksInput, listTasks),
];
