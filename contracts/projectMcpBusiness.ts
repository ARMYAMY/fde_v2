import { z } from "zod";
import { listProjectTasksInput } from "./projectMcp";
import { REQUIREMENT_STAGES } from "./requirementStage";
import { riskLevel } from "./riskEditing";
import { isBusinessDate } from "../domain/project/planDates";
import { RISK_STATUSES } from "../domain/project/riskStatus";

const { projectId, limit, cursor } = listProjectTasksInput.shape;
const date = z.iso.date().refine(isBusinessDate);
export const unfinishedStatuses = ["not_started", "in_progress", "blocked"] as const;

export const listMyTasksInput = z.strictObject({
  projectId: projectId.optional().describe("省略时跨项目查询本人负责或协作的任务"),
  status: z.enum([...unfinishedStatuses, "done", "unfinished", "overdue"]).optional()
    .describe("unfinished 查询未完成，overdue 查询已延期，也可指定单个状态。始终排除已取消任务"),
  dueFrom: date.optional().describe("计划结束日下限，含当天，YYYY-MM-DD"),
  dueTo: date.optional().describe("计划结束日上限，含当天，YYYY-MM-DD"),
  limit, cursor,
}).refine(input => !input.dueFrom || !input.dueTo || input.dueFrom <= input.dueTo);

export const listProjectRequirementsInput = z.strictObject({
  projectId, limit, cursor,
  stage: z.enum(REQUIREMENT_STAGES).optional().describe("需求所属阶段"),
  search: z.string().trim().min(1).max(100).optional().describe("需求名称的部分文字，按字面匹配"),
  requirementId: z.int().positive().optional().describe("指定一条需求以读取关联任务的人员、排期和备注"),
  taskLimit: z.int().min(1).max(50).default(5).describe("每条需求展示的任务条数，默认 5"),
  taskCursor: z.int().positive().optional().describe("仅与 requirementId 同用，传该需求的 nextTaskCursor"),
}).refine(input => input.taskCursor === undefined || input.requirementId !== undefined);

export const listProjectRisksInput = z.strictObject({
  projectId, limit, cursor,
  likelihood: riskLevel.optional().describe("工作台风险程度，高、中、低分别为 high、medium、low"),
  status: z.enum([...RISK_STATUSES, "unclosed"]).optional().describe("处理状态，unclosed 包括全部未关闭风险"),
  ownerUserId: z.int().positive().optional().describe("按风险主负责人 ID 筛选"),
});

export type ListMyTasksInput = z.output<typeof listMyTasksInput>;
export type ListProjectRequirementsInput = z.output<typeof listProjectRequirementsInput>;
export type ListProjectRisksInput = z.output<typeof listProjectRisksInput>;
