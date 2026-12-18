export type CustomerReader = { id: number; role: string };

// Legacy editors may maintain an unassigned master but cannot assign its owner.
export function canTransferCustomerOwner(actor: CustomerReader, ownerId: number | null) {
  return actor.role === "admin" || actor.id === ownerId;
}

export function canMaintainMaster(actor: CustomerReader, followerId: number | null | undefined, legacyOwner: boolean) {
  return actor.role === "admin" || (followerId == null ? legacyOwner : followerId === actor.id);
}

// #168 will supply approved customer IDs from server-side grants, independently of project membership.
export function canReadMaster(groupId: number, canMaintain: boolean, approvedGroups?: ReadonlySet<number>) {
  return canMaintain || approvedGroups?.has(groupId) === true;
}

export function historicIndustry(value: string | null | undefined) {
  const industry = value?.trim();
  return industry && industry !== "未知行业" ? industry : null;
}
