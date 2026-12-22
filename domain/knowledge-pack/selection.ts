import { projectFields, type Adoption } from "../../contracts/knowledgePack";

export function selectionError(input: Adoption) {
  const { visit, project, customerGroupId } = input;
  if (!project && !visit) return "至少选择一项变化";
  if (visit && (!visit.name.trim() || !Object.keys(visit.data).length || !visit.transcriptText?.trim()))
    return "请核对客户、资料与采纳内容";
  if (visit && visit.customerGroupId !== customerGroupId) return "客户引用不一致";
  if (project) {
    if (!customerGroupId && (!visit || project.target.kind !== "new"))
      return "请先指定关联客户";
    const keys = Object.keys(project.changes);
    if (!keys.length || projectFields.some(key => key in project.changes && !project.changes[key]?.trim()))
      return "请填写要采纳的项目内容";
    if (Object.keys(project.evidence ?? {}).some(key => !keys.includes(key)))
      return "来源与所选字段不一致";
  }
  return null;
}
