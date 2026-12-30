import { z } from "zod";
import { REQUIREMENT_STAGES } from "@contracts/requirementStage";
import { assertProjectMemoryWriteEnabled } from "../../../services/featureFlags";
import type { McpTool } from "../../mcp/tool";
import { createManualRequirement, updateRequirement } from "../requirements";
import { projectWriteFields, projectWriteTool } from "./writeTool";

const version = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1);
const title = z.string().trim().min(1).max(200);
const stage = z.enum(REQUIREMENT_STAGES);
const fields = {
  ...projectWriteFields,
  expectedProjectVersion: version.describe("开始编辑时读取的项目版本，重试时不可替换"),
};

const createInput = z.strictObject({ ...fields, title, stage });
const updateInput = z.strictObject({
  ...fields,
  requirementId: z.int().positive(),
  expectedVersion: version.describe("开始编辑时读取的需求版本"),
  title: title.optional(),
  stage: stage.optional(),
  changeReason: z.string().trim().max(1000).optional()
    .describe("手动需求无需原因。已确认的 AI 来源需求保留项目管理权限及原因要求"),
}).refine(input => input.title !== undefined || input.stage !== undefined);

function saved(row: ReturnType<typeof createManualRequirement>) {
  return {
    requirementId: row.id, code: row.code, title: row.title, stage: row.stage, status: row.status,
    version: row.version, projectVersion: row.projectVersion, replayed: row.replayed,
    duplicateCodes: row.duplicateCodes,
  };
}

// Do not add these tools to the read aggregator or the public registry.
export const projectMcpRequirementWriteTools: readonly McpTool[] = [
  projectWriteTool(
    "create_project_requirement",
    "在指定阶段创建已确认的手动需求。返回实际编号和版本。duplicateCodes 是同项目同名提醒，已保存时请勿重复创建。",
    createInput,
    (actor, input) => {
      assertProjectMemoryWriteEnabled();
      const { projectId, operationId, expectedProjectVersion, title, stage } = input;
      return saved(createManualRequirement(actor.id, {
        projectId, expectedProjectVersion, title, stage, priority: "medium",
      }, operationId));
    }
  ),
  projectWriteTool(
    "update_project_requirement",
    "修改需求名称或所属阶段，至少提供一项。保留编号和任务关联，改名后 duplicateCodes 提示同项目同名需求。",
    updateInput,
    (actor, input) => {
      assertProjectMemoryWriteEnabled();
      const { projectId, operationId, requirementId, expectedVersion, expectedProjectVersion,
        title, stage, changeReason } = input;
      return saved(updateRequirement(actor.id, {
        requirementId, expectedVersion, expectedProjectVersion, title, stage, changeReason,
      }, { projectId, operationId }));
    }
  ),
];
