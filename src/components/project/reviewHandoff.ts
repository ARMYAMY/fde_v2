export function reviewHandoff(canManage: boolean, ownerLabel: string, pendingCount?: number | null) {
  if (pendingCount === 0) return "本批整理已完成，没有待审核建议。";
  if (canManage) return "整理已完成，请到「AI整理」核对原文并审核建议。";
  return `整理已完成，你可以查看建议和原文。请${ownerLabel}或管理员审核。`;
}
