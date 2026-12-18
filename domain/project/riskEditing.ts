// Only choose a current project member; management permission alone does not
// make an administrator an eligible risk owner. Null means unassigned.
export function defaultRiskOwner(
  currentUserId: number,
  projectOwnerId: number,
  members: readonly { userId: number }[]
) {
  if (members.some(member => member.userId === currentUserId))
    return currentUserId;
  if (members.some(member => member.userId === projectOwnerId))
    return projectOwnerId;
  return null;
}

export function nextRiskCode(codes: readonly { code: string }[]) {
  const maximum = codes.reduce(
    (max, row) => Math.max(max, Number.parseInt(row.code.slice(5), 10) || 0),
    0
  );
  return `RISK-${String(maximum + 1).padStart(3, "0")}`;
}
