import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { riskDescription, riskEditFields } from "@contracts/riskEditing";
import { riskStatusInput } from "@contracts/riskStatus";
import { riskEditingTransaction, type RiskEditingStore } from "@db/repositories/project-risk/riskEditingRepository";
import type { ProjectActor } from "../../../../domain/project/access";
import { assertProjectMemoryWriteEnabled } from "../../../services/featureFlags";
import type { McpTool } from "../../mcp/tool";
import { requireRiskProject } from "../riskAccess";
import { createRiskIn, updateRiskIn } from "../riskOperations";
import { assignRiskPeopleIn } from "../riskPeople";
import { changeRiskStatusIn } from "../riskStatus";
import { projectWriteFields, projectWriteTool } from "./writeTool";

const { description, likelihood, mitigation, ownerUserId } = riskEditFields.shape;
const { riskId, expectedVersion, status, note } = riskStatusInput.shape;
const target = { ...projectWriteFields, riskId, expectedVersion };
const createInput = z.strictObject({
  ...projectWriteFields, expectedProjectVersion: expectedVersion,
  description: riskDescription, likelihood, mitigation, ownerUserId,
});
const updateInput = z.strictObject({ ...target, description, likelihood, mitigation })
  .refine(input => input.description !== undefined || input.likelihood !== undefined || input.mitigation !== undefined);
const peopleInput = z.strictObject({
  ...target, ownerUserId: ownerUserId.unwrap(), collaboratorIds: z.array(z.int().positive()).max(500),
});
const statusInput = z.strictObject({ ...target, status, note });

// One invocation, one existing use case. Never apply a second command after the first commits.
function saveRisk(
  actor: ProjectActor,
  input: { projectId: number; riskId?: number },
  save: (store: RiskEditingStore) => ReturnType<typeof createRiskIn> & { collaboratorIds?: number[] }
) {
  assertProjectMemoryWriteEnabled();
  return riskEditingTransaction(store => {
    if (input.riskId !== undefined) {
      requireRiskProject(store.access, actor, input.projectId, "read");
      const targetRisk = store.access.getRisk(input.riskId);
      if (!targetRisk || targetRisk.deletedAt || targetRisk.projectId !== input.projectId)
        throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在或已删除" });
    }
    const { risk, replayed, collaboratorIds } = save(store);
    if (risk.projectId !== input.projectId || (input.riskId !== undefined && risk.id !== input.riskId))
      throw new TRPCError({ code: "CONFLICT", message: "风险与操作记录不一致，请核对原操作" });

    // Replays confirm the earlier operation but must describe the current authorized snapshot.
    const { project } = requireRiskProject(store.access, actor, input.projectId, "read");
    return {
      riskId: risk.id, code: risk.code, version: risk.version, projectVersion: project.version,
      description: risk.description, likelihood: risk.likelihood, status: risk.status, mitigation: risk.mitigation,
      ownerUserId: risk.ownerUserId, collaboratorIds: collaboratorIds ?? store.people.collaboratorIds(project.id, risk.id),
      counts: store.counts(project.id), replayed,
    };
  });
}

export const projectMcpRiskWriteTools: readonly McpTool[] = [
  projectWriteTool("create_project_risk",
    "新增一条未关闭风险，返回编号、当前版本和统计。省略主负责人时不指派。普通成员只能指派自己，若要继续编辑请指定自己。协作人和状态须另行提交。",
    createInput, (actor, input) => saveRisk(actor, input, store => createRiskIn(store, actor, input))),
  projectWriteTool("update_project_risk",
    "风险主负责人或项目管理者修改描述、程度或应对措施，至少提供一项。省略的字段保持不变。已关闭风险不能清空措施。",
    updateInput, (actor, { projectId, ...input }) =>
      saveRisk(actor, { projectId, riskId: input.riskId }, store => updateRiskIn(store, actor, input))),
  projectWriteTool("assign_project_risk_members",
    "项目管理者整体设置主负责人和协作名单。主负责人传 null 表示清空，协作人传空数组表示清空，二者不能重合。",
    peopleInput, (actor, { projectId, ...input }) =>
      saveRisk(actor, { projectId, riskId: input.riskId }, store => assignRiskPeopleIn(store, actor, input))),
  projectWriteTool("update_project_risk_status",
    "项目管理者修改风险状态。note 为同次保存的应对措施，省略或传 null 沿用原措施。关闭时必须有有效措施。",
    statusInput, (actor, { projectId, ...input }) =>
      saveRisk(actor, { projectId, riskId: input.riskId }, store => changeRiskStatusIn(store, actor, input))),
];
