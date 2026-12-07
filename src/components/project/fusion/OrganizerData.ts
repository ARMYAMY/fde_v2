export type ManualTarget =
  | "keyItem"
  | "acceptance"
  | "requirementStage"
  | "taskCollaborators"
  | "riskCollaborators"
  | "fileStage"
  | "systemImage"
  | "businessImage"
  | "riskImage"
  | "stackRow"
  | "stackImage"
  | "repoRecord"
  | "profile"
  | "background"
  | "objective"
  | "scope"
  | "requirementRecord"
  | "taskRecord"
  | "riskRecord"
  | "materialRecord";
export type ManualItem = {
  id: string;
  target: ManualTarget;
  content: string;
  note: string;
  accepted: boolean;
  sourceName: string;
  excerpt: string;
  entityId?: string;
  memberIds?: number[];
  recordMode?: "add" | "edit";
  relation?: string;
  projectStatus?: "受阻" | "进行中" | "已结项";
  taskStatus?: "not_started" | "in_progress" | "blocked" | "done" | "cancelled";
  taskNotes?: string;
  startDate?: string;
  endDate?: string;
  blocker?: string;
  riskStatus?: "open" | "mitigating" | "closed";
  ownerId?: number;
  riskLevel?: "low" | "medium" | "high";
  mitigation?: string;
  stage?: string;
  imageId?: string;
  name?: string;
  url?: string;
  branch?: string;
  maintainer?: string;
  repoDescription?: string;
  selection?: string;
  version?: string;
  purpose?: string;
};
export type OrganizerUpload = {
  id: string;
  name: string;
  libraryFileId?: string;
  previewContent?: string;
};
export type OrganizerSession = {
  step: 1 | 2 | 3;
  mode: "manual" | "server";
  runId: number | null;
  batchId: string | null;
  lastId: string | null;
  sourceIds: number[];
  archivedUploads?: { id: string; name: string; sourceId: number }[];
  uploads?: OrganizerUpload[];
  text: string;
  names: string[];
  manual: ManualItem[];
  skipped: number[];
  edits: Record<string, Record<string, unknown>>;
  notes: Record<string, string>;
  owners: Record<string, number>;
  phases: Record<string, number>;
};
export const initialOrganizer: OrganizerSession = {
  step: 1,
  mode: "manual",
  runId: null,
  batchId: null,
  lastId: null,
  sourceIds: [],
  text: "",
  names: [],
  manual: [],
  skipped: [],
  edits: {},
  notes: {},
  owners: {},
  phases: {},
};
export const targetLabel: Record<ManualTarget, string> = {
  profile: "项目基本信息",
  background: "项目背景",
  objective: "项目目标",
  scope: "项目范围",
  requirementRecord: "需求",
  taskRecord: "任务",
  riskRecord: "风险",
  materialRecord: "项目资料",
  keyItem: "关键事项",
  acceptance: "完成标准",
  requirementStage: "需求所属阶段",
  taskCollaborators: "任务协作成员",
  riskCollaborators: "风险协作成员",
  fileStage: "资料所属阶段",
  systemImage: "总体系统架构图",
  businessImage: "核心业务流程图",
  riskImage: "风险图片",
  stackImage: "既有技术栈资料图片",
  stackRow: "技术栈选型（本机记录）",
  repoRecord: "仓库记录",
};
export const targetModule: Record<ManualTarget, string> = {
  profile: "项目概览",
  background: "项目概览",
  objective: "项目概览",
  scope: "项目概览",
  requirementRecord: "需求与任务",
  taskRecord: "需求与任务",
  riskRecord: "风险",
  materialRecord: "资料库",
  keyItem: "项目概览",
  acceptance: "项目概览",
  requirementStage: "需求与任务",
  taskCollaborators: "需求与任务",
  riskCollaborators: "风险",
  fileStage: "资料库",
  systemImage: "项目概览",
  businessImage: "项目概览",
  riskImage: "风险",
  stackImage: "项目概览",
  stackRow: "项目概览",
  repoRecord: "资料库",
};
export type ReviewType =
  | "project_profile"
  | "requirement"
  | "decision"
  | "action_item"
  | "plan_phase"
  | "progress_update"
  | "risk"
  | "stakeholder"
  | "delivery_draft";
export const candidateKinds: Record<ReviewType, [string, string]> = {
  project_profile: ["项目概览", "项目总览"],
  requirement: ["需求与任务", "需求"],
  action_item: ["需求与任务", "任务"],
  risk: ["风险", "风险"],
  decision: ["资料库", "决策"],
  delivery_draft: ["资料库", "交付"],
  progress_update: ["项目概览", "进展"],
  stakeholder: ["项目概览", "关键人"],
  plan_phase: ["需求与任务", "任务所需阶段"],
};
export const contentKeys: Record<ReviewType, string[]> = {
  project_profile: ["background", "objective", "scope", "currentSituation"],
  requirement: ["title"],
  action_item: ["title"],
  risk: ["description", "impact", "mitigation"],
  decision: ["title"],
  delivery_draft: ["name", "versionNo", "scope"],
  progress_update: [
    "title",
    "completedItems",
    "inProgressItems",
    "blockers",
    "nextSteps",
  ],
  stakeholder: ["name"],
  plan_phase: ["title"],
};
export const fieldLabel: Record<string, string> = {
  background: "项目背景",
  objective: "项目目标",
  scope: "项目范围",
  currentSituation: "当前情况",
  title: "内容",
  description: "内容",
  impact: "影响",
  mitigation: "应对",
  name: "名称",
  summary: "摘要",
  versionNo: "版本",
  completedItems: "已完成",
  inProgressItems: "进行中",
  blockers: "受阻",
  nextSteps: "下一步",
};
export function contentText(
  type: ReviewType,
  payload: Record<string, unknown>
) {
  return contentKeys[type]
    .map(k => String(payload[k] ?? "").trim())
    .filter(Boolean)
    .join(" · ");
}
export type OrganizerSource = { name: string; text: string };
export function manualItem(source: OrganizerSource): ManualItem {
  return {
    id: crypto.randomUUID(),
    target: "keyItem",
    accepted: true,
    content: source.text.trim().split(/\r?\n/).find(Boolean) ?? "",
    note: "",
    sourceName: source.name,
    excerpt: source.text,
  };
}
export function sampleSuggestions(
  material: OrganizerSource[],
  owner: number,
  uploads: { id: string; name: string }[],
  stageFile?: { id: string; name: string; stage: string },
  repo?: {
    id: string;
    name: string;
    url: string;
    branch: string;
    maintainer: string;
    description: string;
  }
) {
  const seed = manualItem(material[0]);
  const make = (
    target: ManualTarget,
    content: string,
    fields: Partial<ManualItem> = {}
  ): ManualItem => ({
    ...seed,
    id: crypto.randomUUID(),
    target,
    content,
    accepted: true,
    sourceName: material.map(s => s.name).join("、"),
    excerpt: material
      .map(s => s.text)
      .filter(Boolean)
      .join("\n\n"),
    ...fields,
  });
  const req = make("requirementRecord", "补充异常资料的人工复核流程", {
    stage: "产品定位",
  });
  const items = [
    make(
      "objective",
      "支持邮件与附件统一整理，补齐异常结果的人工复核和来源追溯。"
    ),
    req,
    make("taskRecord", "整理异常材料的复核样例", {
      relation: "new:" + req.id,
      ownerId: owner,
    }),
    make("riskRecord", "试点接口访问权限待确认", {
      ownerId: owner,
      riskLevel: "high",
      mitigation: "确认测试账号及接口授权，安排联调前检查。",
    }),
  ];
  if (uploads[0])
    items.push(
      make("materialRecord", uploads[0].name, {
        imageId: uploads[0].id,
        stage: "其他",
      })
    );
  else if (stageFile)
    items.push(
      make("fileStage", stageFile.name, {
        entityId: stageFile.id,
        stage: stageFile.stage,
      })
    );
  if (repo)
    items.push(
      make("repoRecord", repo.name, {
        entityId: repo.id,
        recordMode: "edit",
        name: repo.name,
        url: repo.url,
        branch: repo.branch,
        maintainer: repo.maintainer,
        repoDescription: repo.description,
      })
    );
  return items;
}
