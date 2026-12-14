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
import { isBrowserProject } from "./demo/enabled";
import { useSampleInventory } from "./useSampleInventory";
import { downloadProjectExport } from "@/features/project/export/download";
import { inventoryLabels } from "@/features/project/export/inventoryLabels";
import { exportPreviewRows } from "../../../../domain/project/exportInventory";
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
type ExportProps = {
  detail: ProjectDetail;
  userId: number;
  onClose: () => void;
};

export function ProjectExport(props: ExportProps) {
  return isBrowserProject(props.detail.project.id) ? (
    <SampleExport {...props} />
  ) : (
    <ExportDialog {...props} />
  );
}

function SampleExport(props: ExportProps) {
  const sample = useSampleInventory(props.detail);
  return <ExportDialog {...props} sample={sample} />;
}

function ExportDialog({
  detail,
  userId,
  onClose,
  sample,
}: ExportProps & { sample?: ReturnType<typeof useSampleInventory> }) {
  const [selected, setSelected] = useState<Section[]>(() =>
    exportModules.map(row => row[0])
  );
  const [history, setHistory] = useState(false);
  const [images, setImages] = useState(true);
  const [format, setFormat] = useState<"md" | "zip">("zip");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [download, setDownload] = useState("");
  const projectId = detail.project.id;
  const query = trpc.projectExport.inventory.useQuery(
    { projectId, history },
    {
      enabled: !sample && detail.abilities.canEdit,
      retry: false,
      staleTime: 0,
      refetchOnMount: "always",
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );
  const server =
    !sample && query.isSuccess && !query.isFetching ? query.data : undefined;
  const inventory = sample ?? (server ? inventoryLabels(server) : null);
  const failed = !sample && query.isError && !query.isFetching;
  const selection = { projectId, selected, history, images, format };
  const controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => controller.current?.abort(),
    [userId, detail.project.id]
  );
  async function submit() {
    if (
      controller.current ||
      !inventory ||
      !detail.abilities.canEdit ||
      (!selected.length && !history)
    )
      return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError("");
    try {
      const result = server
        ? await downloadProjectExport(
            { ...selection, snapshot: server.snapshot },
            current.signal,
            userId
          )
        : await collectProjectExport({
            ...selection,
            userId,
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
      if (!current.signal.aborted) {
        setError(e instanceof Error ? e.message : "导出失败，请重试");
        if (!sample) await query.refetch();
      }
    } finally {
      if (controller.current === current) controller.current = null;
      if (!current.signal.aborted) setBusy(false);
    }
  }
  const count = selected.length + Number(history);
  const allowed = detail.abilities.canEdit;
  const controlsDisabled = busy || !allowed;
  const canCancelZip = busy && format === "zip" && !sample;
  function cancelZip() {
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
  }
  const rows = inventory ? exportPreviewRows(selection, inventory) : [];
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
            {server?.project.name ?? detail.project.name}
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
                            <small>
                              {inventory?.details[key] ??
                                (failed ? "读取失败" : "读取中…")}
                            </small>
                            {key === "library" && server && (
                              <small>
                                {server.canReadRaw
                                  ? server.materials +
                                    " 份可读原文件 · " +
                                    server.bytes.toLocaleString("zh-CN") +
                                    " 字节"
                                  : "无原文件读取权限"}
                              </small>
                            )}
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
                      {exportProjectFilename(
                        server?.project ?? detail.project,
                        format
                      )}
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
                      <li className="p57-export-empty">
                        {!inventory
                          ? failed
                            ? "清单读取失败"
                            : "清单读取中…"
                          : "尚未选择内容"}
                      </li>
                    )}
                  </ul>
                </aside>
              </div>
              {(error || !allowed || failed) && (
                <p className="p57-export-error" role="alert">
                  {failed
                    ? "导出清单读取失败：" + query.error?.message
                    : error || "当前身份没有此项目的导出权限。"}
                  {failed && (
                    <button
                      type="button"
                      className="p57-export-select-all"
                      onClick={() => {
                        setError("");
                        void query.refetch();
                      }}
                    >
                      重新加载
                    </button>
                  )}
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
            disabled={busy && !canCancelZip}
            onClick={
              canCancelZip ? cancelZip : download
                ? () => {
                    setDownload("");
                    if (!sample) void query.refetch();
                    setError("");
                  }
                : onClose
            }
          >
            {canCancelZip ? "取消导出" : download ? "重新选择" : "取消"}
          </Button>
          <Button
            className="p57-export-primary"
            disabled={busy || (!download && (!count || !allowed || !inventory))}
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
