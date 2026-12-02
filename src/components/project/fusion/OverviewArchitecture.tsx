import { useRef, useState } from "react";
import { ArchitectureImage as DiagramImage } from "./ArchitectureImages";
import { useArchitecture } from "./useArchitecture";
import { architectureLimits } from "@contracts/projectArchitecture";
import { Network, Pencil, Plus, ChevronUp, X } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import "./Overview.css";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { useAuth } from "@/hooks/useAuth";
import {
  diagramSections,
  stackColumns,
  type Architecture,
  type Diagram,
  type DiagramSection,
  type OverviewExtras,
  type StackRow,
} from "./OverviewData";
import {
  writeArchitectureImages,
} from "./OverviewMedia";

export function OverviewArchitecture({
  projectId,
  canEdit,
  model,
  save,
}: {
  projectId: number;
  canEdit: boolean;
  model: OverviewExtras;
  save: (update: (prev: OverviewExtras) => OverviewExtras) => void;
}) {
  const { user } = useAuth();
  const shared = useArchitecture(projectId);
  const architecture = shared.server ? (shared.query.data ?? { system: [], business: [] }) : model.architecture;
  const [previewRemote, setPreviewRemote] = useState(false);
  const confirm = useConfirm();
  const notify = useNotify();
  const [edit, setEdit] = useState<Architecture | null>(null);
  const [rows, setRows] = useState<StackRow[] | null>(null);
  const [active, setActive] = useState<DiagramSection>("system");
  const [problem, setProblem] = useState("");
  const base = useRef("");
  const [preview, setPreview] = useState<Diagram | null>(null);
  const [files, setFiles] = useState(() => new Map<string, File>());
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const userId = user?.id ?? 0;
  const rowTemplate = () => ({
    id: crypto.randomUUID(),
    item: "",
    selection: "",
    version: "",
    purpose: "",
  });

  async function removeDiagram(section: DiagramSection, item: Diagram) {
    if (
      !(await confirm({
        title: "移除这张图片？",
        details: <p className="break-words text-base leading-6">{item.name}</p>,
        confirmLabel: "移除图片",
        tone: "danger",
      }))
    )
      return;
    setEdit(
      prev =>
        prev && {
          ...prev,
          [section]: prev[section].filter(row => row.id !== item.id),
        }
    );
    setFiles(current => {
      const next = new Map(current);
      next.delete(item.id);
      return next;
    });
  }

  async function saveImages() {
    if (!edit || !canEdit || !userId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      if (shared.server) {
        await shared.save(edit, files);
        setFiles(new Map()); setEdit(null);
        notify.success("技术架构已保存");
        return;
      }
      await writeArchitectureImages(userId, projectId, files, []);
      const kept = new Set(
        diagramSections.flatMap(([key]) => edit[key]).map(item => item.id)
      );
      const removed = diagramSections
        .flatMap(([key]) => model.architecture[key])
        .filter(item => !kept.has(item.id))
        .map(item => item.id);
      try {
        save(prev => {
          if (JSON.stringify(prev.architecture) !== base.current)
            throw Error("技术架构已有更新，请重新打开后核对。");
          return { ...prev, architecture: edit };
        });
      } catch (error) {
        await writeArchitectureImages(userId, projectId, new Map(), [
          ...files.keys(),
        ]);
        throw error;
      }
      setFiles(new Map());
      setEdit(null);
      await writeArchitectureImages(userId, projectId, new Map(), removed);
      notify.success("技术架构已保存");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "图片保存失败");
      notify.error(
        "图片保存失败",
        error instanceof Error ? error.message : undefined
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const legacyText =
    typeof model.architecture.stack === "string"
      ? model.architecture.stack
      : model.architecture.stackText;
  const legacyImages = Array.isArray(model.architecture.stack)
    ? model.architecture.stack
    : (model.architecture.images?.stack ?? []);
  const closeImages = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      if (shared.server && await shared.cancel()) notify.success("上次保存已成功，已刷新当前图片");
      setFiles(new Map()); setEdit(null); setProblem("");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "未能取消，请恢复连接后重试");
    } finally { busyRef.current = false; setBusy(false); }
  };
  async function openImages() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    setProblem("");
    try {
      if (shared.server) {
        const result = await shared.begin();
        setFiles(result.files); setEdit(result.architecture);
      } else {
        setFiles(new Map());
        base.current = JSON.stringify(model.architecture);
        setEdit({ ...model.architecture });
      }
      setActive("system");
    } catch (error) { setProblem(error instanceof Error ? error.message : "架构图片读取失败"); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const closeRows = () => {
    setRows(null);
    setProblem("");
  };
  function galleryItem(item: Diagram, section?: DiagramSection, remote = shared.server) {
    return (
      <figure className="fo-image" key={item.id}>
        <button
          type="button"
          className="fo-picture-open"
          aria-label={"放大查看" + item.name}
          onClick={() => { setPreviewRemote(remote); setPreview(item); }}
        >
          <DiagramImage
            {...{ item, userId, projectId, remote }}
            file={files.get(item.id)}
          />
        </button>
        <figcaption title={item.name}>{item.name}</figcaption>
        {section && (
          <button
            type="button"
            className="fo-remove-image"
            aria-label={"移除" + item.name}
            disabled={busy}
            onClick={() => void removeDiagram(section, item)}
          >
            <X size={14} />
          </button>
        )}
      </figure>
    );
  }
  function saveStack() {
    if (!rows || !canEdit) return;
    const cleaned = rows
      .filter(row => stackColumns.some(([key]) => row[key].trim()))
      .map(row => ({
        ...row,
        ...Object.fromEntries(
          stackColumns.map(([key]) => [key, row[key].trim()])
        ),
      }));
    if (cleaned.some(row => !row.item)) {
      setProblem("请为每一行填写技术项名称。");
      return;
    }
    try {
      save(prev => {
        if (JSON.stringify(prev.stack) !== base.current)
          throw Error("技术栈已有更新，请重新打开后核对。");
        return { ...prev, stack: cleaned };
      });
      closeRows();
      notify.success("技术栈已保存");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "技术栈保存失败");
    }
  }
  async function removeRow(row: StackRow) {
    if (
      await confirm({
        title: "删除这条技术选型？",
        details: (
          <p className="break-words text-base">{row.item || "未命名技术项"}</p>
        ),
        confirmLabel: "删除",
        tone: "danger",
      })
    )
      setRows(prev => prev?.filter(r => r.id !== row.id) ?? []);
  }
  return (
    <details className="fo-arch">
      <summary>
        <Network size={18} />
        技术架构
        <ChevronUp size={16} className="fo-fold-chevron" />
      </summary>
      <div className="fo-arch-body">
        {canEdit && (
          <div className="fo-arch-actions">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void openImages()}
              disabled={busy || (shared.server && shared.query.isLoading)}
            >
              <Pencil />
              编辑架构图片
            </Button>
          </div>
        )}
        {problem && !edit && <p className="fo-error" role="alert">{problem}</p>}
        {shared.server && shared.query.isError && <p className="fo-error" role="alert">{shared.query.error.message} <button type="button" onClick={() => void shared.query.refetch()}>重试</button></p>}
        {shared.server && shared.pending && !edit && <p className="text-sm text-slate-500">有未完成的图片编辑，请点击“编辑架构图片”核对或恢复。</p>}
        <div className="fo-diagram-sections">
          {diagramSections.map(([key, title]) => (
            <section key={key} aria-label={title}>
              <h3>{title}</h3>
              {architecture[key].length ? (
                <div className="fo-gallery">
                  {architecture[key].map(item => galleryItem(item))}
                </div>
              ) : (
                <p className="fo-arch-empty">{shared.server && shared.query.isLoading ? "正在读取图片…" : shared.server && shared.query.isError ? "图片暂时无法读取" : "暂未添加图片"}</p>
              )}
            </section>
          ))}
        </div>
        {shared.server && (model.architecture.system.length > 0 || model.architecture.business.length > 0) && (
          <details className="fo-legacy"><summary>本机旧架构图片（未同步）</summary>
            <p>仅供人工核对，需要时请重新选择原图上传。</p>
            {diagramSections.map(([key, title]) => <section key={key}><h3>{title}</h3><div className="fo-gallery">{model.architecture[key].map(item => galleryItem(item, undefined, false))}</div></section>)}
          </details>
        )}
        <section className="fo-stack" aria-label="技术栈选型">
          <header>
            <h3>技术栈选型</h3>
            {canEdit && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  base.current = JSON.stringify(model.stack);
                  setProblem("");
                  setRows(model.stack.map(row => ({ ...row })));
                }}
              >
                编辑技术栈
              </Button>
            )}
          </header>
          <div className="fo-table-scroll">
            <table className="fo-stack-table">
              <thead>
                <tr>
                  {stackColumns.map(([key, label]) => (
                    <th scope="col" key={key}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {model.stack.map(row => (
                  <tr key={row.id}>
                    {stackColumns.map(([key]) => (
                      <td key={key}>{row[key] || "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!model.stack.length && (
            <p className="fo-arch-empty">暂未记录技术栈选型</p>
          )}
          <details className="fo-legacy">
            <summary>既有技术栈资料</summary>
            {legacyText && <p>{legacyText}</p>}
            {legacyImages.length > 0 && (
              <div className="fo-gallery">
                {legacyImages.map(item => galleryItem(item, undefined, false))}
              </div>
            )}
            {!legacyText && !legacyImages.length && <p>暂无既有技术栈资料</p>}
          </details>
        </section>
      </div>
      <Dialog
        open={!!edit}
        onOpenChange={open => {
          if (!open) void closeImages();
        }}
      >
        <DialogContent
          showCloseButton={!busy}
          aria-describedby={undefined}
          className="fo-dialog fo-image-dialog"
        >
          <DialogHeader>
            <DialogTitle>编辑技术架构</DialogTitle>
          </DialogHeader>
          {edit && (
            <Tabs
              value={active}
              onValueChange={key => setActive(key as DiagramSection)}
            >
              <TabsList className="fo-arch-tabs" aria-label="技术架构栏目">
                {diagramSections.map(([key, title]) => (
                  <TabsTrigger value={key} key={key} disabled={busy}>
                    {title}
                    <small>{edit[key].length}</small>
                  </TabsTrigger>
                ))}
              </TabsList>
              {diagramSections.map(([key, title]) => (
                <TabsContent key={key} value={key}>
                  <div className="fo-gallery fo-edit-gallery">
                    {edit[key].map(item => galleryItem(item, key))}
                    <label className="fo-add-picture">
                      <Plus size={24} />
                      <span>添加图片</span>
                      <input
                        type="file"
                        multiple
                        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                        disabled={busy}
                        aria-label={"选择" + title + "图片"}
                        onChange={e => {
                          const chosen = Array.from(
                            e.currentTarget.files ?? []
                          );
                          e.target.value = "";
                          if (chosen.some(f => !["image/png", "image/jpeg", "image/webp"].includes(f.type) || !f.size || f.size > architectureLimits.fileBytes)) {
                            setProblem("请选择 PNG、JPEG 或 WebP 图片，单张不超过10MB。");
                            return;
                          }
                          if ((edit?.[key].length ?? 0) + chosen.length > architectureLimits.perSection) {
                            setProblem("每类最多保存10张图片。"); return;
                          }
                          const staged = new Map<string, File>();
                          const added = chosen.map(file => {
                            const id = crypto.randomUUID();
                            staged.set(id, file);
                            return { id, name: file.name };
                          });
                          setFiles(current => new Map([...current, ...staged]));
                          setEdit(
                            current =>
                              current && {
                                ...current,
                                [key]: [...current[key], ...added],
                              }
                          );
                          setProblem("");
                        }}
                      />
                    </label>
                  </div>
                </TabsContent>
              ))}
            </Tabs>
          )}
          {problem && (
            <p className="fo-error" role="alert">
              {problem}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => void closeImages()}>
              取消
            </Button>
            <Button disabled={busy} onClick={() => void saveImages()}>
              {busy ? "保存中…" : "保存技术架构"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!rows}
        onOpenChange={open => {
          if (!open) closeRows();
        }}
      >
        <DialogContent aria-describedby={undefined} className="fo-dialog">
          <DialogHeader>
            <DialogTitle>编辑技术栈选型</DialogTitle>
          </DialogHeader>
          <div className="fo-table-scroll">
            <table className="fo-stack-table fo-stack-editor">
              <thead>
                <tr>
                  {[...stackColumns.map(col => col[1]), "操作"].map(label => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows?.map((row, index) => (
                  <tr key={row.id}>
                    {stackColumns.map(([key, label]) => (
                      <td key={key}>
                        <input
                          maxLength={200}
                          aria-label={label + " " + (index + 1)}
                          value={row[key]}
                          onChange={e =>
                            setRows(
                              prev =>
                                prev?.map(r =>
                                  r.id === row.id
                                    ? { ...r, [key]: e.target.value }
                                    : r
                                ) ?? []
                            )
                          }
                        />
                      </td>
                    ))}
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={"移除技术项 " + (index + 1)}
                        onClick={() => void removeRow(row)}
                      >
                        移除
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRows(prev => [...(prev ?? []), rowTemplate()])}
            >
              添加技术项
            </Button>
          </div>
          {problem && (
            <p role="alert" className="fo-error">
              {problem}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeRows}>
              取消
            </Button>
            <Button onClick={saveStack}>保存技术栈</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!preview}
        onOpenChange={open => {
          if (!open) setPreview(null);
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="fo-dialog fo-preview"
        >
          <DialogHeader>
            <DialogTitle>{preview?.name}</DialogTitle>
          </DialogHeader>
          {preview && (
            <DiagramImage
              remote={previewRemote}
              item={preview}
              userId={userId}
              projectId={projectId}
              file={files.get(preview.id)}
            />
          )}
        </DialogContent>
      </Dialog>
    </details>
  );
}
