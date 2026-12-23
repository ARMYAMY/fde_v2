import type { OverviewField, ProjectKnowledgeInput } from "../../contracts/projectKnowledge";

export const overviewFields = (input: ProjectKnowledgeInput) =>
  Object.keys(input.changes) as OverviewField[];

export function invalidSelection(input: ProjectKnowledgeInput) {
  const fields = overviewFields(input);
  if (!fields.length && !input.items.length) return "请选择项目采纳内容";
  const changes = input.changeRefs ?? {};
  if (Object.keys(changes).length !== fields.length ||
      fields.some(field => !input.changes[field]?.trim() || !changes[field]))
    return "请逐项核对项目概览的值、决定和来源";
  const fixed = new Map<string, string>();
  const sourceKey = (s: {sourceId: string; version: number}) => JSON.stringify([s.sourceId, s.version]);
  for (const source of input.sourceRefs) {
    if (fixed.has(sourceKey(source))) return "固定来源版本重复";
    fixed.set(sourceKey(source), source.digest);
  }
  const keys = new Set<string>();
  const targets = new Set<string>();
  const requirements = new Set<string>();
  for (const row of [...fields.map(field => changes[field]!), ...input.items]) {
    if (keys.has(row.candidateKey)) return "候选不能重复采纳";
    keys.add(row.candidateKey);
    if (row.sourceRefs.some(ref => fixed.get(sourceKey(ref)) !== ref.digest))
      return "采纳来源与已核对版本不一致";
  }
  for (const item of input.items) {
    if (item.kind === "requirement") requirements.add(item.candidateKey);
    if (item.operation === "update") {
      const target = item.kind + ":" + item.targetRef.id;
      if (input.target.kind === "new" || targets.has(target)) return "请核对更新目标，不能重复修改同一条记录";
      targets.add(target);
      if (!Object.entries(item.value).some(([field, value]) =>
        !["changeReason", "duplicateTitleConfirmation", "requirementRef"].includes(field) && value !== undefined))
        return "更新内容不能为空";
    }
  }
  for (const item of input.items) {
    if (item.kind !== "task") continue;
    const ref = item.value.requirementRef;
    if (ref && "candidateKey" in ref && !requirements.has(ref.candidateKey))
      return "请同时采纳任务所属需求，或选择同项目已有需求";
  }
}

export function validKnowledgeRequirement(status: string) {
  return status === "confirmed" || status === "in_progress";
}
