import { z } from "zod";

const projectId = z.int().positive().describe("从 list_projects 获取的项目 ID");
const page = {
  limit: z.int().min(1).max(50).default(20).describe("每页条数，默认 20"),
  cursor: z.int().positive().optional().describe("翻页时原样传入上一页的 nextCursor，并保持其他筛选不变"),
};

export const listProjectsInput = z.strictObject({
  ...page,
  search: z.string().trim().min(1).max(100).optional().describe("项目名称或编号的部分文字"),
  scope: z.enum(["all", "mine"]).default("all").describe("all 为全部可读项目，mine 只看本人负责或参与的项目"),
});

export const getProjectInput = z.strictObject({ projectId });

export const listProjectTasksInput = z.strictObject({
  ...page,
  projectId,
  status: z.enum(["not_started", "in_progress", "blocked", "done", "cancelled"])
    .optional().describe("未开始、进行中、受阻、已完成或已取消，省略时查询全部状态"),
});

export type ListProjectsInput = z.output<typeof listProjectsInput>;
export type ListProjectTasksInput = z.output<typeof listProjectTasksInput>;
