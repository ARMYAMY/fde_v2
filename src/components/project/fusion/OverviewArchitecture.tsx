import { useEffect, useRef, useState } from "react";
import { Network, Pencil, Plus, ChevronUp, X } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { OverviewTechStack } from "./OverviewTechStack";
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
  type Architecture,
  type Diagram,
  type DiagramSection,
  type OverviewExtras,
} from "./OverviewData";
import {
  readArchitectureImage,
  writeArchitectureImages,
} from "./OverviewMedia";

function DiagramImage({
  item,
  file,
  projectId,
  userId,
}: {
  item: Diagram;
  file?: File;
  projectId: number;
  userId: number;
}) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let disposed = false;
    let url = "";
    async function load() {
      try {
        const blob =
          file ?? (await readArchitectureImage(userId, projectId, item.id));
        if (!disposed && blob) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      } catch {
        if (!disposed) setSrc("");
      }
    }
    void load();
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, item.id, userId, projectId]);
  return src ? (
    <img
      src={src}
      alt={item.name}
      className="h-full max-h-[70vh] w-full object-contain"
    />
  ) : (
    <span className="text-sm text-zinc-500">{item.name}</span>
  );
}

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
  const confirm = useConfirm();
  const notify = useNotify();
  const [edit, setEdit] = useState<Architecture | null>(null);
  const [active, setActive] = useState<DiagramSection>("system");
  const [problem, setProblem] = useState("");
  const base = useRef("");
  const [preview, setPreview] = useState<Diagram | null>(null);
  const [files, setFiles] = useState(() => new Map<string, File>());
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const userId = user?.id ?? 0;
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
  const closeImages = () => {
    if (!busyRef.current) {
      setFiles(new Map());
      setEdit(null);
      setProblem("");
    }
  };
  function galleryItem(item: Diagram, section?: DiagramSection) {
    return (
      <figure className="fo-image" key={item.id}>
        <button
          type="button"
          className="fo-picture-open"
          aria-label={"放大查看" + item.name}
          onClick={() => setPreview(item)}
        >
          <DiagramImage
            {...{ item, userId, projectId }}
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
              onClick={() => {
                setFiles(new Map());
                setActive("system");
                setProblem("");
                base.current = JSON.stringify(model.architecture);
                setEdit({ ...model.architecture });
              }}
            >
              <Pencil />
              编辑架构图片
            </Button>
          </div>
        )}
        <div className="fo-diagram-sections">
          {diagramSections.map(([key, title]) => (
            <section key={key} aria-label={title}>
              <h3>{title}</h3>
              {model.architecture[key].length ? (
                <div className="fo-gallery">
                  {model.architecture[key].map(item => galleryItem(item))}
                </div>
              ) : (
                <p className="fo-arch-empty">暂未添加图片</p>
              )}
            </section>
          ))}
        </div>
        <OverviewTechStack key={userId + ':' + projectId} {...{ projectId, canEdit, model, save }}>
          <details className="fo-legacy">
            <summary>既有技术栈资料</summary>
            {legacyText && <p>{legacyText}</p>}
            {legacyImages.length > 0 && (
              <div className="fo-gallery">
                {legacyImages.map(item => galleryItem(item))}
              </div>
            )}
            {!legacyText && !legacyImages.length && <p>暂无既有技术栈资料</p>}
          </details>
        </OverviewTechStack>
      </div>
      <Dialog
        open={!!edit}
        onOpenChange={open => {
          if (!open) closeImages();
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
                        accept="image/*"
                        disabled={busy}
                        aria-label={"选择" + title + "图片"}
                        onChange={e => {
                          const chosen = Array.from(
                            e.currentTarget.files ?? []
                          );
                          e.target.value = "";
                          if (chosen.some(f => !f.type.startsWith("image/"))) {
                            setProblem("请选择图片文件。");
                            return;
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
            <Button variant="outline" disabled={busy} onClick={closeImages}>
              取消
            </Button>
            <Button disabled={busy} onClick={() => void saveImages()}>
              {busy ? "保存中…" : "保存技术架构"}
            </Button>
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
