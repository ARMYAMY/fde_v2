import { useEffect, useRef, useState } from "react";
import {
  Check,
  ClipboardList,
  Download,
  FileText,
  Folder,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  ShieldAlert,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useProjectLocal } from "./localState";
import { usePlanModel } from "./PlanModel";
import { emptyOverview, diagramSections } from "./OverviewData";
import { isBrowserProject } from "./demo/enabled";
import type { FileExtras, LocalFile, RepositoryRecord } from "./LibraryData";
import type { RiskExtras } from "./RisksMedia";
import "./PlanViews.css";
import "./ProjectExport.css";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import type { ProjectDetail } from "./catalog";
import {
  collectProjectExport,
  exportProjectFilename,
  exportModules,
  type Section,
} from "./exportProject";

const icons = {
  overview: LayoutDashboard,
  plan: ClipboardList,
  requirements: ListChecks,
  risks: ShieldAlert,
  library: Folder,
  repositories: GitBranch,
};
function useExportInventory(detail: ProjectDetail) {
  const projectId = detail.project.id;
  const plan = usePlanModel({ projectId, canEdit: false });
  const flags = trpc.project.featureFlags.useQuery();
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { retry: false }
  );
  const repositories = trpc.githubIntegration.listRepositories.useQuery(
    { projectId },
    { enabled: flags.data?.projectGithubSync === true, retry: false }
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
  const sharedArchitecture = trpc.project.getArchitecture.useQuery({ projectId }, { enabled: !isBrowserProject(projectId), retry: false });
  const diagrams = isBrowserProject(projectId) ? overview.architecture : sharedArchitecture.data;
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
  const remoteRepos =
    repositories.data?.filter(
      row =>
        row.status === "active" &&
        !repos.some(
          saved =>
            saved.id === "github:" + row.id && (saved.deletedAt || saved.purged)
        )
    ) ?? [];
  const repoCount =
    remoteRepos.length +
    repos.filter(
      row => !row.id.startsWith("github:") && !row.deletedAt && !row.purged
    ).length;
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
      repositories:
        repositories.isLoading && flags.data?.projectGithubSync
          ? "读取中…"
          : repoCount + " 个仓库",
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

export function ProjectExport({
  detail,
  userId,
  onClose,
}: {
  detail: ProjectDetail;
  userId: number;
  onClose: () => void;
}) {
  const inventory = useExportInventory(detail);
  const [selected, setSelected] = useState<Section[]>(() =>
    exportModules.map(row => row[0])
  );
  const [history, setHistory] = useState(false);
  const [images, setImages] = useState(true);
  const [format, setFormat] = useState<"md" | "zip">("zip");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [download, setDownload] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => controller.current?.abort(),
    [userId, detail.project.id]
  );
  async function submit() {
    if (
      controller.current ||
      !detail.abilities.canEdit ||
      (!selected.length && !history)
    )
      return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError("");
    try {
      const result = await collectProjectExport({
        projectId: detail.project.id,
        userId,
        selected,
        history,
        images,
        format,
        signal: current.signal,
      });
      current.signal.throwIfAborted();
      if (
        JSON.parse(localStorage.getItem("ai_fde_user") || "null")?.id !== userId
      )
        throw Error("登录账号已切换，请重新打开项目");
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.name;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      setDownload(result.name);
    } catch (e) {
      if (!current.signal.aborted)
        setError(e instanceof Error ? e.message : "导出失败，请重试");
    } finally {
      if (controller.current === current) controller.current = null;
      if (!current.signal.aborted) setBusy(false);
    }
  }
  const count = selected.length + Number(history);
  const allowed = detail.abilities.canEdit;
  const controlsDisabled = busy || !allowed;
  const rows: { label: string; count?: number }[] = [];
  if (count && format === "zip") rows.push({ label: "项目汇总.md" });
  for (const [key, title, path] of exportModules) {
    if (selected.includes(key))
      rows.push({ label: format === "zip" ? path : title });
  }
  if (history)
    rows.push({ label: format === "zip" ? "07_AI整理历史.md" : "AI整理历史" });
  if (format === "zip") {
    if (selected.includes("library") && inventory.materials)
      rows.push({ label: "资料/", count: inventory.materials });
    if (images && selected.includes("overview") && inventory.architecture)
      rows.push({ label: "架构图片/", count: inventory.architecture });
    if (images && selected.includes("risks") && inventory.riskImages)
      rows.push({ label: "风险图片/", count: inventory.riskImages });
  }
  function change(action: () => void) {
    setError("");
    action();
  }
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !controller.current) onClose();
      }}
    >
      <DialogContent
        className="fp-view fusion-export p1-dialog p57-export-dialog"
        showCloseButton={!busy}
        aria-busy={busy}
        onEscapeKeyDown={event => {
          if (controller.current) event.preventDefault();
        }}
        onInteractOutside={event => {
          if (controller.current) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>导出项目资料</DialogTitle>
          <DialogDescription className="p57-export-project">
            {detail.project.name}
          </DialogDescription>
        </DialogHeader>
        <div className="p1-dialog-body p57-export-body" aria-busy={busy}>
          {download ? (
            <div className="p57-export-complete" role="status">
              <span className="p57-export-complete-icon">
                <Check size={28} aria-hidden />
              </span>
              <h3>导出完成</h3>
              <p>{download}</p>
              <small>已导出 {count} 类内容</small>
            </div>
          ) : (
            <>
              <div
                className="p57-export-formats"
                role="radiogroup"
                aria-label="导出格式"
              >
                {(["md", "zip"] as const).map(v => (
                  <label key={v} className={format === v ? "selected" : ""}>
                    <input
                      type="radio"
                      name="fusion-export-format"
                      value={v}
                      disabled={controlsDisabled}
                      checked={format === v}
                      onChange={() => change(() => setFormat(v))}
                    />
                    {v === "md" ? "Markdown 汇总" : "ZIP 资料包"}
                  </label>
                ))}
              </div>
              <div className="p57-export-builder">
                <div className="p57-export-selection">
                  <div className="p57-export-section-head">
                    <strong>导出内容</strong>
                    <button
                      type="button"
                      className="p57-export-select-all"
                      disabled={controlsDisabled}
                      onClick={() =>
                        change(() =>
                          setSelected(
                            selected.length === exportModules.length
                              ? []
                              : exportModules.map(([key]) => key)
                          )
                        )
                      }
                    >
                      {selected.length === exportModules.length
                        ? "清空"
                        : "全选"}
                    </button>
                  </div>
                  <div className="p57-export-modules">
                    {exportModules.map(([key, title]) => {
                      const Icon = icons[key];
                      return (
                        <label className="p57-export-module" key={key}>
                          <input
                            type="checkbox"
                            checked={selected.includes(key)}
                            disabled={controlsDisabled}
                            onChange={event =>
                              change(() =>
                                setSelected(
                                  event.target.checked
                                    ? [...selected, key]
                                    : selected.filter(k => k !== key)
                                )
                              )
                            }
                          />
                          <span className="p57-export-module-copy">
                            <span>{title}</span>
                            <small>{inventory.details[key]}</small>
                          </span>
                          <Icon size={16} aria-hidden />
                        </label>
                      );
                    })}
                  </div>
                  <div className="p57-export-options">
                    <label>
                      <input
                        type="checkbox"
                        disabled={controlsDisabled}
                        checked={history}
                        onChange={e =>
                          change(() => setHistory(e.target.checked))
                        }
                      />
                      附带 AI 整理历史
                    </label>
                    {format === "zip" && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={controlsDisabled}
                          checked={images}
                          onChange={e =>
                            change(() => setImages(e.target.checked))
                          }
                        />
                        附带风险与架构图片
                      </label>
                    )}
                  </div>
                </div>
                <aside className="p57-export-preview" aria-label="导出清单预览">
                  <span className="p57-export-preview-label">导出预览</span>
                  <div className="p57-export-root-file">
                    <FileText size={18} aria-hidden />
                    <strong>
                      {exportProjectFilename(detail.project, format)}
                    </strong>
                  </div>
                  <ul className="p57-export-tree">
                    {rows.length ? (
                      rows.map(row => (
                        <li key={row.label}>
                          {row.count === undefined ? (
                            <FileText size={15} aria-hidden />
                          ) : (
                            <Folder size={15} aria-hidden />
                          )}
                          <span>{row.label}</span>
                          {row.count !== undefined && (
                            <small>{row.count} 项</small>
                          )}
                        </li>
                      ))
                    ) : (
                      <li className="p57-export-empty">尚未选择内容</li>
                    )}
                  </ul>
                </aside>
              </div>
              {(error || !allowed) && (
                <p className="p57-export-error" role="alert">
                  {error || "当前身份没有此项目的导出权限。"}
                </p>
              )}
            </>
          )}
        </div>
        <DialogFooter className="p57-export-footer">
          <span className="p57-export-selection-count" aria-live="polite">
            {download ? "" : "已选择 " + count + " 类内容"}
          </span>
          <Button
            variant="outline"
            disabled={busy}
            onClick={
              download
                ? () => {
                    setDownload("");
                    setError("");
                  }
                : onClose
            }
          >
            {download ? "重新选择" : "取消"}
          </Button>
          <Button
            className="p57-export-primary"
            disabled={busy || (!download && (!count || !allowed))}
            onClick={download ? onClose : () => void submit()}
          >
            {download ? (
              "完成"
            ) : busy ? (
              "正在导出…"
            ) : (
              <>
                <Download size={15} aria-hidden />
                导出所选内容
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
