import { trpc } from "@/providers/trpc";
import { useProjectLocal } from "./localState";
import { usePlanModel } from "./PlanModel";
import { emptyOverview, diagramSections } from "./OverviewData";

import type { FileExtras, LocalFile, RepositoryRecord } from "./LibraryData";
import type { RiskExtras } from "./RisksMedia";
import type { ProjectDetail } from "./catalog";
export function useSampleInventory(detail: ProjectDetail) {
  const projectId = detail.project.id;
  const plan = usePlanModel({ projectId, canEdit: false });

  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { retry: false, staleTime: 0 }
  );
  const risks = trpc.projectRisk.list.useQuery({ projectId }, { retry: false });
  const [riskExtras] = useProjectLocal<RiskExtras>(projectId, "riskExtras", {});
  const [fileExtras] = useProjectLocal<FileExtras>(
    projectId,
    "libraryFiles",
    {}
  );
  const [localFiles] = useProjectLocal<LocalFile[]>(
    projectId,
    "libraryLocalFiles",
    []
  );
  const [repos] = useProjectLocal<RepositoryRecord[]>(
    projectId,
    "libraryRepos",
    []
  );
  const [overview] = useProjectLocal(projectId, "overview", emptyOverview);
  const diagrams = overview.architecture;
  const fields = [
    detail.project.background,
    detail.project.objective,
    detail.project.scope,
    overview.acceptance,
  ].filter(value => value?.trim()).length;
  const architecture = diagramSections.reduce(
    (count, [key]) => count + (diagrams?.[key].length ?? 0),
    0
  );
  const activeRisks = risks.data?.filter(row => !riskExtras[row.id]?.hidden);
  const activeFile = (id: string) =>
    !fileExtras[id]?.deletedAt && !fileExtras[id]?.purged;
  const files = (sources.data?.items ?? []).filter(row =>
    activeFile(String(row.id))
  );
  const local = sources.data?.canReadRaw
    ? localFiles.filter(row => activeFile(row.id))
    : [];
  const repoCount = repos.filter(row => !row.deletedAt && !row.purged).length;
  return {
    details: {
      overview:
        fields +
        " 项概览 · " +
        overview.keyItems.length +
        " 条关键事项 · " +
        architecture +
        " 张架构图",
      plan: plan.loading
        ? "读取中…"
        : plan.groups.length + " 个阶段 · " + plan.reqs.length + " 条需求",
      requirements: plan.loading
        ? "读取中…"
        : plan.reqs.length + " 条需求 · " + plan.tasks.length + " 项任务",
      risks: activeRisks ? activeRisks.length + " 条风险" : "读取中…",
      library: sources.data
        ? files.length + local.length + " 份当前关联资料"
        : "读取中…",
      repositories: repoCount + " 个仓库",
    },
    architecture,
    riskImages: (activeRisks ?? []).reduce(
      (total, row) => total + (riskExtras[row.id]?.images?.length || 0),
      0
    ),
    materials: sources.data?.canReadRaw
      ? local.length +
        files.filter(
          f => f.storageKey || f.contentText || f.sourceType === "note"
        ).length
      : 0,
  };
}
