export type RiskPeople = {
  ownerUserId: number | null;
  collaboratorIds: number[];
};

// Historical assignments may remain in their existing role or be removed. Only new
// assignments need current membership; changing roles is a new assignment too.
export function evaluateRiskPeople(
  requested: RiskPeople,
  eligibleIds: readonly number[],
  previous?: RiskPeople
): { ok: true; people: RiskPeople } | { ok: false; message: string } {
  const { ownerUserId } = requested;
  const collaboratorIds = [...new Set(requested.collaboratorIds)].sort((a, b) => a - b);
  if (ownerUserId !== null && collaboratorIds.includes(ownerUserId))
    return { ok: false, message: "主负责人不能同时是协作人" };
  const eligible = new Set(eligibleIds);
  if ((ownerUserId !== null && ownerUserId !== previous?.ownerUserId && !eligible.has(ownerUserId)) ||
      collaboratorIds.some(id => !previous?.collaboratorIds.includes(id) && !eligible.has(id)))
    return { ok: false, message: "人员分工未保存，请选择当前项目的有效成员" };
  return { ok: true, people: { ownerUserId, collaboratorIds } };
}
