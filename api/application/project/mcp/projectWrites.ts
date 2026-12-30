import { z } from "zod";
import { ProjectUpdateSchema } from "@contracts/project";
import { KeyItemCreateSchema, KeyItemUpdateSchema } from "@contracts/projectKeyItems";
import { getProjectInput } from "@contracts/projectMcp";
import type { McpTool } from "../../mcp/tool";
import { listOverviewItems, overviewFields, writeOverview } from "./overviewOperations";
import { projectReadTool } from "./readTool";
import { projectWriteFields, projectWriteTool } from "./writeTool";

const projectVersion = ProjectUpdateSchema.shape.expectedVersion.describe("读取时的项目版本");
const transition = {
  ...projectWriteFields,
  expectedVersion: projectVersion,
  reason: z.string().trim().min(1).max(500),
};

const overview = z.strictObject({
  ...projectWriteFields,
  expectedVersion: projectVersion,
  background: ProjectUpdateSchema.shape.background,
  objective: ProjectUpdateSchema.shape.objective,
  scope: ProjectUpdateSchema.shape.scope,
  acceptance: ProjectUpdateSchema.shape.acceptance,
}).refine(input => overviewFields.some(field => input[field] !== undefined));

// These exports are intentionally separate from the public MCP registry.
export const projectMcpOverviewWriteTools: readonly McpTool[] = [
  projectWriteTool(
    "change_project_stage",
    "修改项目当前阶段。stageId 必须来自对应类型的阶段字典，传 null 清空阶段。",
    z.strictObject({ ...transition, stageId: z.int().positive().nullable() }),
    (actor, input) => writeOverview(actor, { kind: "stage", input })
  ),
  projectWriteTool(
    "change_project_status",
    "项目负责人或管理员变更状态。仅进行中可标记 blocked，传 active 可以解除受阻。",
    z.strictObject({ ...transition, status: z.enum(["active", "on_hold", "completed", "blocked"]) }),
    (actor, input) => writeOverview(actor, { kind: "status", input })
  ),
  projectWriteTool(
    "update_project_overview",
    "修改项目背景、目标、范围、完成标准中的至少一项。每项最多 500 字，传 null 清空，省略保留。",
    overview,
    (actor, input) => writeOverview(actor, { kind: "overview", input })
  ),
  projectWriteTool(
    "create_project_key_item",
    "新增一条项目关键事项，最多 200 字。操作 UUID 同时作为事项 key，重试保留原 UUID。",
    z.strictObject({ ...projectWriteFields, text: KeyItemCreateSchema.shape.text }),
    (actor, input) => writeOverview(actor, { kind: "createItem", input })
  ),
  projectWriteTool(
    "update_project_key_item",
    "编辑一条关键事项，最多 200 字。使用 list_project_key_items 返回的 key 和事项版本。",
    z.strictObject({
      ...projectWriteFields,
      key: KeyItemUpdateSchema.shape.key,
      expectedVersion: KeyItemUpdateSchema.shape.expectedVersion.describe("读取时的事项版本"),
      text: KeyItemUpdateSchema.shape.text,
    }),
    (actor, input) => writeOverview(actor, { kind: "editItem", input })
  ),
];

export const projectMcpKeyItemReadTools: readonly McpTool[] = [
  projectReadTool(
    "list_project_key_items",
    "查询项目版本及未删除关键事项的 key、内容和事项版本。",
    getProjectInput,
    listOverviewItems
  ),
];
