import { isBrowserProject } from "./demo/enabled";
import {
  isSampleTarget,
  sampleRecordWarning,
  applySampleRecords,
} from "./OrganizerSampleRecords";
import { trpc } from "@/providers/trpc";
import {
  useProjectLocal,
  readProjectLocal,
  mutateProjectLocalBatch,
} from "./localState";
import { emptyPlanning, stages, statusText } from "./PlanModel";
import {
  materialStages,
  safeURL,
  storeLibraryBlob,
  deleteLibraryBlob,
  type RepositoryRecord,
  type FileExtras,
  type LocalFile,
} from "./LibraryData";
import { saveRiskImage, dropRiskImage, type RiskExtras } from "./RisksMedia";
import { readProjectMedia, writeProjectMedia } from "./OverviewMedia";
import { emptyOverview, type ReviewSnapshot } from "./OverviewData";
import {
  initialOrganizer,
  targetLabel,
  type ManualItem,
  type ManualTarget,
} from "./OrganizerData";

type Choice = {
  id: string;
  name: string;
  owner?: number | null;
  fields?: Record<string, unknown>;
};
export function useManualTargets(projectId: number, enabled: boolean) {
  const flags = trpc.project.featureFlags.useQuery(undefined);
  const reqs = trpc.requirement.list.useQuery(
    { projectId },
    { enabled, retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery(
    { projectId },
    { enabled: enabled && !!flags.data?.projectPlan, retry: false }
  );
  const risk = trpc.projectRisk.list.useQuery(
    { projectId },
    { enabled, retry: false }
  );
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { enabled, retry: false }
  );
  const details = trpc.project.get.useQuery(
    { projectId },
    { enabled, retry: false }
  );
  const [local] = useProjectLocal(projectId, "planning", emptyPlanning);
  const [extra] = useProjectLocal<RiskExtras>(projectId, "riskExtras", {});
  const [files] = useProjectLocal<FileExtras>(projectId, "libraryFiles", {});
  const [localFiles] = useProjectLocal<LocalFile[]>(
    projectId,
    "libraryLocalFiles",
    []
  );
  const [session] = useProjectLocal(projectId, "organizer", initialOrganizer);
  const [repos] = useProjectLocal<RepositoryRecord[]>(
    projectId,
    "libraryRepos",
    []
  );
  const [overview] = useProjectLocal(projectId, "overview", emptyOverview);
  const images = (session.uploads ?? []).filter(
    f => !f.previewContent && /\.(png|jpe?g|gif|webp)$/i.test(f.name)
  );
  const members = (details.data?.members ?? []).map(m => ({
    id: m.userId,
    name: m.displayName || m.username,
  }));
  const tasks = [
    ...(plan.data?.phases.flatMap(p => p.tasks) ?? []),
    ...(plan.data?.unassignedTasks ?? []),
  ];
  const choices: Record<ManualTarget, Choice[]> = {
    keyItem: overview.keyItems.map(k => ({ id: k.id, name: k.text })),
    profile: [],
    background: [],
    objective: [],
    scope: [],
    requirementRecord: [],
    taskRecord: [],
    riskRecord: [],
    materialRecord: [],
    acceptance: [],
    systemImage: [],
    businessImage: [],
    stackImage: [],
    stackRow: overview.stack.map(r => ({
      id: r.id,
      name: r.item,
      fields: {
        name: r.item,
        selection: r.selection,
        version: r.version,
        purpose: r.purpose,
      },
    })),
    repoRecord: repos
      .filter(r => !r.deletedAt && !r.purged)
      .map(r => ({
        id: r.id,
        name: r.name,
        fields: {
          name: r.name,
          url: r.url,
          branch: r.branch,
          maintainer: r.maintainer,
          repoDescription: r.description,
        },
      })),
    riskImage: [],
    requirementStage: (reqs.data ?? [])
      .filter(r => !local.hiddenRequirements.includes(r.id))
      .map(r => ({
        id: String(r.id),
        name: r.title,
        fields: {
          stage: isBrowserProject(projectId)
            ? local.stages[r.id] || "产品定位"
            : r.stage,
        },
      })),
    taskCollaborators: tasks
      .filter(
        t =>
          (!isBrowserProject(projectId) || !local.hiddenTasks.includes(t.id)) &&
          (!t.requirements.length ||
            t.requirements.some(r => !isBrowserProject(projectId) || !local.hiddenRequirements.includes(r.id)))
      )
      .map(t => ({ id: String(t.id), name: t.title, owner: t.ownerUserId })),
    riskCollaborators: (risk.data ?? [])
      .filter(r => !extra[r.id]?.hidden)
      .map(r => ({
        id: String(r.id),
        name: r.description,
        owner: r.ownerUserId,
      })),
    fileStage: [
      ...(sources.data?.items ?? []).map(f => ({
        id: String(f.id),
        name: f.title,
      })),
      ...(sources.data?.canReadRaw
        ? localFiles.map(f => ({ id: f.id, name: f.name }))
        : []),
    ].filter(f => !files[f.id]?.deletedAt && !files[f.id]?.purged),
  };
  choices.riskImage = choices.riskCollaborators;
  choices.requirementRecord = choices.requirementStage;
  choices.taskRecord = choices.taskCollaborators.map(r => {
    const t = tasks.find(t => String(t.id) === r.id)!;
    return {
      ...r,
      fields: {
        ownerId: t.ownerUserId,
        taskStatus: t.status,
        taskNotes: t.notes ?? "",
        blocker: t.blockerNote ?? "",
        startDate: t.plannedStartDate ?? "",
        endDate: t.plannedEndDate ?? "",
        relation: t.requirements[0] ? "id:" + t.requirements[0].id : "",
        memberIds: (t.collaborators ?? []).map(person => person.userId),
      },
    };
  });
  choices.riskRecord = choices.riskCollaborators.map(r => {
    const riskRow = risk.data!.find(row => String(row.id) === r.id)!;
    return {
      ...r,
      fields: {
        ownerId: riskRow.ownerUserId,
        riskLevel: riskRow.likelihood,
        riskStatus: riskRow.status,
        mitigation: riskRow.mitigation ?? "",
        memberIds: extra[riskRow.id]?.collaborators ?? [],
      },
    };
  });
  return {
    sample: isBrowserProject(projectId),
    draftUploads: (session.uploads ?? []).filter(f => !f.libraryFileId),
    draftItems: session.manual,
    images,
    repos,
    choices,
    members,
    canAdjust:
      isBrowserProject(projectId) || flags.data?.projectMemoryWrite === true,
  };
}
export type Targets = ReturnType<typeof useManualTargets>;
export const plainTarget = (target: ManualTarget) =>
  target === "keyItem" || target === "acceptance" || isSampleTarget(target);
export const isImage = (t: ManualTarget) =>
  ["systemImage", "businessImage", "riskImage", "stackImage"].includes(t);
export const addsRecord = (t: ManualTarget) =>
  [
    "keyItem",
    "systemImage",
    "businessImage",
    "riskImage",
    "stackRow",
    "stackImage",
    "repoRecord",
  ].includes(t);
export const needsEntity = (t: ManualTarget) =>
  [
    "riskImage",
    "fileStage",
    "requirementStage",
    "riskCollaborators",
    "taskCollaborators",
  ].includes(t);
export const isStage = (target: ManualTarget) =>
  target === "requirementStage" || target === "fileStage";
export function manualDetails(
  item: ManualItem,
  targets: Targets
): [string, string][] {
  const fields: [string, string][] = [];
  const append = (label: string, value?: string) => {
    if (value) fields.push([label, value]);
  };
  if (item.target === "profile") {
    append("项目状态", item.projectStatus ?? "进行中");
    append("当前阶段", item.stage ?? "产品定位");
  }
  if (item.target === "requirementRecord" || item.target === "materialRecord")
    append(
      "所属阶段",
      item.stage || (item.target === "requirementRecord" ? "产品定位" : "其他")
    );
  if (item.target === "taskRecord" || item.target === "riskRecord") {
    append(
      "主负责人",
      targets.members.find(m => m.id === item.ownerId)?.name ?? "项目负责人"
    );
    append(
      "协作人",
      item.memberIds
        ?.map(id => targets.members.find(m => m.id === id)?.name)
        .filter(Boolean)
        .join("、")
    );
  }
  if (item.target === "taskRecord") {
    append("任务状态", statusText(item.taskStatus ?? "not_started"));
    append("计划开始日期", item.startDate);
    append("计划结束日期", item.endDate);
    append(
      "关联需求",
      targets.choices.requirementRecord.find(
        r => "id:" + r.id === item.relation
      )?.name ||
        targets.draftItems
          .filter(r => r.target === "requirementRecord")
          .map(r => ({ id: "new:" + r.id, title: "本批 · " + r.content }))
          .find(r => r.id === item.relation)?.title ||
        "待选择"
    );
    append("备注", item.taskNotes);
    append("受阻原因", item.blocker);
  }
  if (item.target === "riskRecord") {
    append(
      "风险程度",
      { high: "高", medium: "中", low: "低" }[item.riskLevel ?? "medium"]
    );
    append(
      "处理状态",
      { open: "待处理", mitigating: "跟进中", closed: "已关闭" }[
        item.riskStatus ?? "open"
      ]
    );
    append("风险应对", item.mitigation);
  }
  if (item.target === "repoRecord") {
    append("维护成员", item.maintainer);
    append("仓库用途", item.repoDescription);
  }
  return fields;
}
export function formatManual(item: ManualItem, targets: Targets) {
  if (plainTarget(item.target) || isSampleTarget(item.target))
    return item.content;
  const entity = targets.choices[item.target].find(r => r.id === item.entityId);
  if (isImage(item.target))
    return [entity?.name, targets.images.find(f => f.id === item.imageId)?.name]
      .filter(Boolean)
      .join(" → ");
  if (item.target === "stackRow")
    return [item.name, item.selection, item.version, item.purpose]
      .filter(Boolean)
      .join(" · ");
  if (item.target === "repoRecord")
    return [item.name, item.url, item.branch].filter(Boolean).join(" · ");
  const change = isStage(item.target)
    ? item.stage
    : (item.memberIds ?? [])
        .map(id => targets.members.find(m => m.id === id)?.name)
        .filter(Boolean)
        .join("、") || "无协作成员";
  return [entity?.name, change].filter(Boolean).join(" → ");
}
const manualStageWarning = "请取消采用此项，前往需求卡片保存团队共享的阶段。";
const manualPeopleWarning = "请取消采用此项，前往任务卡片保存团队共享的人员分工。";
export function targetWarning(
  item: ManualItem,
  all: ManualItem[],
  targets: Targets
) {
  if (!item.accepted) return "";
  if (item.target === "taskCollaborators" && !targets.sample) return manualPeopleWarning;
  if (item.target === "requirementStage" && !targets.sample)
    return manualStageWarning;
  if (
    item.recordMode === "edit" &&
    ["keyItem", "stackRow", "repoRecord"].includes(item.target) &&
    !targets.choices[item.target].some(r => r.id === item.entityId)
  )
    return "请选择有效的修改对象。";
  if (isSampleTarget(item.target))
    return sampleRecordWarning(item, all, targets);
  if (plainTarget(item.target)) return "";
  if (!targets.canAdjust) return "当前环境未开放此字段的编辑。";
  const entity = targets.choices[item.target].find(r => r.id === item.entityId);
  if (needsEntity(item.target) && !entity)
    return (
      "请选择当前项目中有效的" + targetLabel[item.target].slice(0, 2) + "。"
    );
  if (isImage(item.target)) {
    if (!targets.images.some(f => f.id === item.imageId))
      return "请选择本批上传的 PNG、JPEG、GIF 或 WebP 图片。";
    if (
      all.some(
        r =>
          r.id !== item.id &&
          r.accepted &&
          r.target === item.target &&
          r.entityId === item.entityId &&
          r.imageId === item.imageId
      )
    )
      return "本批重复添加相同图片。";
    return "";
  }
  if (item.target === "stackRow")
    return item.name?.trim() && item.selection?.trim()
      ? ""
      : "请填写技术项和选型。";
  if (item.target === "repoRecord") {
    if (!item.name?.trim() || !safeURL(item.url ?? ""))
      return "请填写仓库名称和有效的 HTTP 或 HTTPS 地址。";
    if (
      targets.repos.some(
        r =>
          !r.deletedAt &&
          !r.purged &&
          r.id !== item.entityId &&
          r.url === safeURL(item.url ?? "")
      ) ||
      all.some(
        r =>
          r.accepted &&
          r.id !== item.id &&
          r.target === "repoRecord" &&
          safeURL(r.url ?? "") === safeURL(item.url ?? "")
      )
    )
      return "已存在相同仓库地址。";
    return "";
  }
  if (
    all.some(
      r =>
        r.accepted &&
        r.id !== item.id &&
        r.target === item.target &&
        r.entityId === item.entityId
    )
  )
    return "本批重复修改同一项，请合并或取消其中一条。";
  if (
    isStage(item.target) &&
    !(item.target === "fileStage" ? materialStages : stages).includes(
      item.stage ?? ""
    )
  )
    return "请选择一个有效阶段。";
  if (
    !isStage(item.target) &&
    (!Array.isArray(item.memberIds) ||
      item.memberIds.some(
        id => id === entity?.owner || !targets.members.some(m => m.id === id)
      ))
  )
    return "请核对协作成员后保存。";
  return "";
}
function writeManualRecords(
  userId: number,
  projectId: number,
  review: ReviewSnapshot,
  items: ManualItem[],
  images: Map<string, { id: string; name: string }>,
  materials: Map<string, LocalFile>
) {
  const overview = {
    ...readProjectLocal(userId, projectId, "overview", emptyOverview),
  };
  const session = readProjectLocal(
    userId,
    projectId,
    "organizer",
    initialOrganizer
  );
  if (
    session.batchId !== review.id ||
    session.step !== 2 ||
    JSON.stringify(session.manual) !== JSON.stringify(items)
  )
    throw Error("本批状态已变更，请重新核对。");
  const planning = {
    ...readProjectLocal(userId, projectId, "planning", emptyPlanning),
  };
  const risks = readProjectLocal<RiskExtras>(
    userId,
    projectId,
    "riskExtras",
    {}
  );
  const files = readProjectLocal<FileExtras>(
    userId,
    projectId,
    "libraryFiles",
    {}
  );
  let repos = readProjectLocal<RepositoryRecord[]>(
    userId,
    projectId,
    "libraryRepos",
    []
  );
  const libraryLocalFiles = readProjectLocal<LocalFile[]>(
    userId,
    projectId,
    "libraryLocalFiles",
    []
  );
  const changes: Record<string, unknown> = {};
  if (!overview.reviews?.some(r => r.id === review.id)) {
    for (const item of items.filter(i => i.accepted)) {
      const entity = item.entityId ?? "";
      if (
        (item.target === "requirementStage" &&
          planning.hiddenRequirements.includes(Number(entity))) ||
        (item.target === "taskCollaborators" &&
          isBrowserProject(projectId) && planning.hiddenTasks.includes(Number(entity))) ||
        (item.target.startsWith("risk") && risks[entity]?.hidden) ||
        (item.target === "fileStage" &&
          (files[entity]?.deletedAt || files[entity]?.purged))
      )
        throw Error("关联记录已变更，请刷新后重新核对。");
      switch (item.target) {
        case "riskImage":
          risks[entity] = {
            ...risks[entity],
            images: [...(risks[entity]?.images ?? []), images.get(item.id)!],
          };
          changes.riskExtras = risks;
          break;
        case "stackImage":
          overview.architecture = {
            ...overview.architecture,
            images: {
              ...overview.architecture.images,
              stack: [
                ...(overview.architecture.images?.stack ??
                  (Array.isArray(overview.architecture.stack)
                    ? overview.architecture.stack
                    : [])),
                images.get(item.id)!,
              ],
            },
          };
          break;
        case "systemImage":
        case "businessImage": {
          const section = item.target === "systemImage" ? "system" : "business";
          overview.architecture = {
            ...overview.architecture,
            [section]: [
              ...overview.architecture[section],
              images.get(item.id)!,
            ],
          };
          break;
        }
        case "stackRow":
          if (item.recordMode === "edit") {
            if (!overview.stack.some(r => r.id === item.entityId))
              throw Error("所选技术项已删除。");
            overview.stack = overview.stack.map(r =>
              r.id === item.entityId
                ? {
                    ...r,
                    item: item.name!.trim(),
                    selection: item.selection?.trim() ?? "",
                    version: item.version?.trim() ?? "",
                    purpose: item.purpose?.trim() ?? "",
                  }
                : r
            );
            break;
          }
          overview.stack = [
            ...overview.stack,
            {
              id: item.id,
              item: item.name!.trim(),
              selection: item.selection!.trim(),
              version: item.version?.trim() ?? "",
              purpose: item.purpose?.trim() ?? "",
            },
          ];
          break;
        case "profile":
        case "background":
        case "objective":
        case "scope":
        case "requirementRecord":
        case "taskRecord":
        case "riskRecord":
          break;
        case "materialRecord": {
          const file = materials.get(item.id)!;
          libraryLocalFiles.push(file);
          files[file.id] = { stage: item.stage || "其他" };
          changes.libraryLocalFiles = libraryLocalFiles;
          changes.libraryFiles = files;
          break;
        }
        case "repoRecord":
          if (item.recordMode === "edit") {
            const existing = repos.find(
              r => r.id === item.entityId && !r.deletedAt && !r.purged
            );
            if (!existing) throw Error("关联仓库已删除。");
            repos = repos.map(r =>
              r === existing
                ? {
                    ...r,
                    maintainer: item.maintainer ?? r.maintainer,
                    description: item.repoDescription ?? r.description,
                    name: item.name!.trim(),
                    url: safeURL(item.url!),
                    branch: item.branch?.trim() || "main",
                  }
                : r
            );
            changes.libraryRepos = repos;
            break;
          }
          repos = [
            ...repos,
            {
              id: "local:" + item.id,
              name: item.name!.trim(),
              url: safeURL(item.url!),
              branch: item.branch?.trim() || "main",
              description: item.repoDescription ?? "",
              maintainer: item.maintainer ?? "",
              createdAt: review.time,
            },
          ];
          changes.libraryRepos = repos;
          break;
        case "keyItem":
          if (item.recordMode === "edit") {
            if (!overview.keyItems.some(r => r.id === item.entityId))
              throw Error("所选关键事项已删除。");
            overview.keyItems = overview.keyItems.map(r =>
              r.id === item.entityId ? { ...r, text: item.content.trim() } : r
            );
            break;
          }
          overview.keyItems = [
            ...overview.keyItems,
            { id: item.id, text: item.content.trim() },
          ];
          break;
        case "acceptance":
          overview.acceptance = item.content.trim();
          break;
        case "requirementStage":
          if (!isBrowserProject(projectId)) throw Error(manualStageWarning);
          planning.stages = { ...planning.stages, [entity]: item.stage! };
          changes.planning = planning;
          break;
        case "taskCollaborators":
          if (!isBrowserProject(projectId)) throw Error(manualPeopleWarning);
          break;
        case "riskCollaborators":
          risks[entity] = {
            ...risks[entity],
            collaborators: item.memberIds ?? [],
          };
          changes.riskExtras = risks;
          break;
        case "fileStage":
          files[entity] = { ...files[entity], stage: item.stage };
          changes.libraryFiles = files;
          break;
      }
    }
    changes.overview = {
      ...overview,
      reviews: [review, ...(overview.reviews ?? [])],
    };
    if (items.some(i => i.accepted && (isSampleTarget(i.target) || i.target === "taskCollaborators")))
      Object.assign(
        changes,
        applySampleRecords(
          userId,
          projectId,
          items,
          planning,
          review.time,
          risks
        )
      );
  }
  mutateProjectLocalBatch(userId, projectId, {
    ...changes,
    organizer: {
      ...initialOrganizer,
      step: 3,
      mode: "manual",
      lastId: review.id,
    },
  });
}
export async function commitManual(
  userId: number,
  projectId: number,
  review: ReviewSnapshot,
  items: ManualItem[]
) {
  const written: { id: string; name: string; riskId?: number }[] = [];
  const images = new Map<string, { id: string; name: string }>();
  const materials = new Map<string, LocalFile>();
  try {
    for (const item of items.filter(i => i.accepted && isImage(i.target))) {
      const upload = review.uploads?.find(f => f.id === item.imageId);
      const blob =
        upload && (await readProjectMedia(userId, projectId, upload.id));
      if (
        !upload ||
        !blob ||
        !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
          blob.type
        )
      )
        throw Error("无法读取所选图片，请更换后重试。");
      const id = crypto.randomUUID(),
        name = upload.name;
      if (item.target === "riskImage") {
        const riskId = Number(item.entityId);
        await saveRiskImage(
          [userId, projectId, riskId, id],
          new File([blob], name, { type: blob.type })
        );
        written.push({ id, name, riskId });
      } else {
        await writeProjectMedia(userId, projectId, new Map([[id, blob]]), []);
        written.push({ id, name });
      }
      images.set(item.id, { id, name });
    }
    for (const item of items.filter(
      i => i.accepted && i.target === "materialRecord"
    )) {
      if (!isBrowserProject(projectId)) throw Error("此项目不支持样例写入。");
      const upload = review.uploads?.find(f => f.id === item.imageId);
      const blob =
        upload && (await readProjectMedia(userId, projectId, upload.id));
      if (!upload || !blob) throw Error("所选资料已无法读取。");
      const id = crypto.randomUUID(),
        name = item.content.trim() || upload.name;
      await storeLibraryBlob(
        userId,
        projectId,
        id,
        new File([blob], name, { type: blob.type })
      );
      materials.set(item.id, {
        id,
        name,
        size: blob.size,
        mime: blob.type,
        createdAt: review.time,
        uploader: "当前成员",
      });
    }
    writeManualRecords(userId, projectId, review, items, images, materials);
  } catch (error) {
    await Promise.allSettled(
      [...materials.values()].map(f =>
        deleteLibraryBlob(userId, projectId, f.id)
      )
    );
    await Promise.allSettled(
      written.map(f =>
        f.riskId
          ? dropRiskImage([userId, projectId, f.riskId, f.id])
          : writeProjectMedia(userId, projectId, new Map(), [f.id])
      )
    );
    throw error;
  }
}
