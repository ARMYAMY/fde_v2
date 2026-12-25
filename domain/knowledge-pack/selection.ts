import { projectFields, type Adoption } from "../../contracts/knowledgePack";

import { MAX_VISIT_MATERIAL_LENGTH } from "../../contracts/visitMaterials";

export function selectionError(input: Adoption) {
  const { visit, project, customerGroupId } = input;
  const originals=input.materials?.refs.some(ref=>ref.archiveOriginal);
  if (originals && !project) return "请指定原件所属项目";
  if (!project && !visit) return "至少选择一项变化";
  if (visit && (!visit.name.trim() || !Object.keys(visit.data).length || !visit.transcriptText?.trim()))
    return "请核对客户、资料与采纳内容";
  if (visit?.transcriptText && visit.transcriptText.length > MAX_VISIT_MATERIAL_LENGTH) return "原文超出材料长度上限";
  if (visit && visit.customerGroupId !== customerGroupId) return "客户引用不一致";
  if (project) {
    if (!customerGroupId && (!visit || project.target.kind !== "new"))
      return "请先指定关联客户";
    const keys = Object.keys(project.changes);
    const items = project.items ?? [];
    if ((!keys.length && !items.length && !originals) || projectFields.some(key => key in project.changes && !project.changes[key]?.trim()))
      return "请填写要采纳的项目内容";
    if (Object.keys(project.evidence ?? {}).some(key => !keys.includes(key)))
      return "来源与所选字段不一致";
    if (visit && project.sourceText !== undefined && project.sourceText !== visit.transcriptText)
      return "联合采纳必须使用同一份正文";
    const source = visit?.transcriptText ?? project.sourceText;
    if (Object.values(project.evidence ?? {}).some(quote=>!quote || !source?.includes(quote)) ||
        items.some(item=>!source?.includes(item.quote))) return "项目依据与本次正文不一致";
    if (new Set(items.map(i=>i.key)).size !== items.length) return "项目候选重复";
    for (const item of items) {
      const ref = item.requirement;
      if (item.kind !== "task" && ref !== undefined) return "仅任务可关联需求";
      if (item.kind === "task" && (ref === undefined ||
        (typeof ref === "number" ? project.target.kind !== "existing" :
          !items.some(i=>i.kind==="requirement" && i.key===ref)))) return "请为任务选择一条有效需求";
    }
  }
  return null;
}
