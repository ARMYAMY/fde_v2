import { riskClosureError } from "../../../../../domain/project/riskStatus";
import type { BrowserData } from "./data";

export function mutateRisk(
  state: BrowserData,
  path: string,
  input: Record<string, unknown>
): { handled: boolean; result?: unknown } {
  if (
    ![
      "projectRisk.create",
      "projectRisk.update",
      "projectRisk.changeStatus",
    ].includes(path)
  )
    return { handled: false };
  const project = state.detail.project;
  const creating = path === "projectRisk.create";
  const issue = creating
    ? ({
        id: Math.max(1211000, ...state.risks.map(r => r.id)) + 1,
        projectId: project.id,
        code: "RISK-" + String(1 + state.risks.length).padStart(3, "0"),
        description: "",
        impact: null,
        mitigation: null,
        likelihood: "medium",
        status: "open",
        ownerUserId: null,
        createdBy: project.ownerUserId,
        version: 0,
        sourceDocumentId: null, deletedAt: null, deletedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } satisfies BrowserData["risks"][number])
    : structuredClone(state.risks.find(r => r.id === input.riskId));
  if (!issue) throw Error("找不到该风险");
  if (
    creating
      ? input.expectedProjectVersion !== undefined &&
        input.expectedProjectVersion !== project.version
      : input.expectedVersion !== undefined &&
        input.expectedVersion !== issue.version
  )
    throw Error("风险已更新，请刷新后重试");
  if (input.description !== undefined)
    issue.description = String(input.description).trim();
  if (!issue.description) throw Error("请填写风险内容");
  if (input.mitigation !== undefined)
    issue.mitigation =
      input.mitigation === null ? null : String(input.mitigation);
  if (input.impact !== undefined)
    issue.impact = input.impact === null ? null : String(input.impact);
  if (input.ownerUserId !== undefined) {
    if (
      input.ownerUserId !== null &&
      !state.detail.members.some(m => m.userId === input.ownerUserId)
    )
      throw Error("请选择项目成员");
    issue.ownerUserId =
      input.ownerUserId === null ? null : Number(input.ownerUserId);
  }
  if (input.likelihood !== undefined) {
    if (
      input.likelihood !== "high" &&
      input.likelihood !== "medium" &&
      input.likelihood !== "low"
    )
      throw Error("风险程度无效");
    issue.likelihood = input.likelihood;
  }
  if (input.status !== undefined) {
    if (
      input.status !== "open" &&
      input.status !== "mitigating" &&
      input.status !== "closed"
    )
      throw Error("风险状态无效");
    issue.status = input.status;
  }
  if (input.note != null) issue.mitigation = String(input.note).trim();
  const invalid = riskClosureError(issue.status, issue.mitigation);
  if (invalid) throw Error(invalid);
  if (creating) state.risks.unshift(issue);
  else {
    issue.version++;
    issue.updatedAt = new Date();
    state.risks = state.risks.map(row => row.id === issue.id ? issue : row);
  }
  return { handled: true, result: creating ? issue : { ok: true, risk: issue } };
}
