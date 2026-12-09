import type { BrowserData } from "./data";
import type { RouterOutputs } from "@/providers/trpc";

// Browser samples remain an explicitly local sandbox; never import old RiskExtras as a roster.
export function readSampleRiskPeople(state: BrowserData): RouterOutputs["projectRisk"]["people"] {
  const eligible = state.detail.members.map(({ userId, username, displayName }) => ({ userId, username, displayName }));
  return { eligible, risks: state.risks.map(risk => {
    const owner = eligible.find(person => person.userId === risk.ownerUserId);
    return { riskId: risk.id, version: risk.version, ownerUserId: risk.ownerUserId,
      username: owner?.username ?? null, displayName: owner?.displayName ?? null,
      collaborators: (state.riskPeople?.[risk.id] ?? []).filter(id => id !== risk.ownerUserId).map(userId => ({
        riskId: risk.id, userId, username: eligible.find(person => person.userId === userId)?.username ?? "原项目成员",
        displayName: eligible.find(person => person.userId === userId)?.displayName ?? null,
      })) };
  }) };
}

export function assignSampleRiskPeople(state: BrowserData, input: Record<string, unknown>) {
  if (!state.detail.abilities.canManage) throw Error("只有项目管理者可以分配人员");
  const risk = state.risks.find(row => row.id === input.riskId);
  if (!risk) throw Error("风险不存在");
  if (risk.version !== input.expectedVersion) throw Error("风险已被其他人更新");
  if (input.ownerUserId !== null && (!Number.isInteger(input.ownerUserId) || Number(input.ownerUserId) < 1))
    throw Error("请选择有效负责人");
  if (!Array.isArray(input.collaboratorIds) || input.collaboratorIds.some(id => !Number.isInteger(id) || id < 1))
    throw Error("请选择有效协作人");
  const ownerUserId = input.ownerUserId as number | null;
  const collaboratorIds = [...new Set(input.collaboratorIds as number[])].sort((a, b) => a - b);
  if (ownerUserId !== null && collaboratorIds.includes(ownerUserId)) throw Error("主负责人不能同时是协作人");
  const eligible = new Set(state.detail.members.map(person => person.userId));
  if ((ownerUserId !== null && !eligible.has(ownerUserId)) || collaboratorIds.some(id => !eligible.has(id)))
    throw Error("请选择当前项目成员");
  risk.ownerUserId = ownerUserId;
  risk.version++;
  risk.updatedAt = new Date();
  state.riskPeople = { ...state.riskPeople, [risk.id]: collaboratorIds };
  return { riskId: risk.id, version: risk.version, ownerUserId, collaboratorIds };
}
