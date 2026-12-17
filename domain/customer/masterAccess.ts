export type CustomerReader = { id: number; role: string };

// Legacy editors may maintain an unassigned master but cannot assign its owner.
export function canTransferCustomerOwner(actor: CustomerReader, ownerId: number | null) {
  return actor.role === "admin" || actor.id === ownerId;
}

export function canMaintainMaster(actor: CustomerReader, followerId: number | null | undefined, legacyOwner: boolean) {
  return actor.role === "admin" || (followerId == null ? legacyOwner : followerId === actor.id);
}

// An object grant never participates in canMaintainMaster.
export function canReadMaster(groupId: number, canMaintain: boolean, approvedGroups?: ReadonlySet<number>) {
  return canMaintain || approvedGroups?.has(groupId) === true;
}

export function historicIndustry(value: string | null | undefined) {
  const industry = value?.trim();
  return industry && industry !== "未知行业" ? industry : null;
}
