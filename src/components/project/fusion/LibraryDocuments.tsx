import { DownloadOriginalButton } from "@/features/project/library/DownloadOriginalButton";
import { libraryFileLimit, libraryExtensions } from "@contracts/libraryUpload";
import { useEffect, useState } from "react";
import { trpcClient } from "@/providers/trpc";
import { isBrowserProject } from "./demo/enabled";
import { Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import {
  fileKind,
  materialTime,
  materialStages,
  prettySize,
  readLibraryBlob,
  safeURL,
  type Material,
  type Source,
} from "./LibraryData";

export function FileIcon({ name }: { name: string }) {
  const [kind, letter, label] = fileKind(name);
  return (
    <span className={"fl-file-icon fl-" + kind} aria-label={label}>
      {kind === "pdf" ? (
        <svg
          viewBox="0 0 28 28"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12.5 23V5.5h5.2a4.8 4.8 0 0 1 0 9.6H7.5a3.6 3.6 0 0 0 0 7.2h5" />
        </svg>
      ) : (
        <span>{letter}</span>
      )}
    </span>
  );
}

export function UploadDocuments({
  stage,
  onSave,
  onDone,
  onClose,
}: {
  stage: string;
  onSave: (file: File, stage: string) => Promise<void>;
  onDone: () => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<File[]>([]);
  const [category, setCategory] = useState(stage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = useConfirm();
  const add = (files: File[]) => {
    if (files.length !== 1) {
      setError("请每次选择一个文件");
      return;
    }
    setSelected(files);
    setError("");
  };
  async function upload() {
    if (busy || !category || !selected.length) return;
    if (
      selected.length !== 1 ||
      !selected[0].size ||
      selected[0].size > libraryFileLimit
    ) {
      setError("请选择一个非空文件，单文件最大50 MiB");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave(selected[0], category);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={v => {
        if (!v && !busy) onClose();
      }}
    >
      <DialogContent
        className="fl-dialog fl-upload-dialog"
        showCloseButton={!busy}
      >
        <DialogTitle>上传项目资料</DialogTitle>
        <div className="fl-dialog-body">
          <label className="fl-field">
            所属阶段
            <select
              disabled={busy}
              value={category}
              onChange={e => setCategory(e.target.value)}
            >
              <option value="">请选择所属阶段</option>
              {materialStages.map(s => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label
            className="fl-upload"
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault();
              if (!busy) add(Array.from(e.dataTransfer.files));
            }}
          >
            <Upload size={24} />
            <strong>添加本次项目文件</strong>
            <span>选择资料文件（单文件最大50 MiB）</span>
            <input
              aria-label="选择资料文件"
              type="file"
              accept={libraryExtensions.map(ext => "." + ext).join(",")}
              disabled={busy}
              onChange={e => {
                add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </label>
          {selected.map((file, index) => (
            <div className="fl-queued" key={file.name + "-" + index}>
              <span>{file.name}</span>
              <small>{prettySize(file.size)}</small>
              <button
                aria-label={"移除 " + file.name}
                disabled={busy}
                onClick={async () => {
                  if (
                    await confirm({
                      title: "移除这份待上传资料？",
                      description: file.name,
                      tone: "danger",
                      confirmLabel: "移除资料",
                    })
                  )
                    setSelected(prev => prev.filter((_, idx) => idx !== index));
                }}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            onClick={() => void upload()}
            disabled={busy || !category || !selected.length}
          >
            {busy ? "正在保存…" : "保存到资料库"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type PreviewProps = {
  item: Material;
  userId: number;
  projectId: number;
  allowRaw: boolean;
  loadBlob?: () => Promise<Blob | undefined>;
  onClose: () => void;
};

export function MaterialPreview(props: PreviewProps) {
  const key = [props.projectId, props.userId, props.item.id, props.item.source?.version, props.allowRaw].join(":");
  return <PreviewDialog key={key} {...props} />;
}

function PreviewDialog({item, userId, projectId, allowRaw, loadBlob, onClose}: PreviewProps) {
  const sample = isBrowserProject(projectId);
  const sampleSource = sample ? item.source : undefined;
  const serverId = sample ? undefined : item.source?.id;
  const [current, setCurrent] = useState<{row: Source; canReadRaw: boolean; downloadable: boolean}>();
  const source = current?.row ?? sampleSource;
  const readable = allowRaw && (!serverId || current?.canReadRaw === true);
  const [blob, setBlob] = useState<Blob>();
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState("");
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true,
      objectURL = "";
    const controller = new AbortController();
    async function load() {
      setProblem("");
      setBlob(undefined);
      setUrl("");
      setText("");
      setCurrent(undefined);
      setLoading(true);
      try {
        let content: Blob | undefined;
        if (serverId) {
          const list = await trpcClient.projectMemory.listSources.query(
            {projectId, includeArchived: false}, {signal: controller.signal}
          );
          if (!active) return;
          const row = list.items.find(entry => entry.projectId === projectId && entry.id === serverId);
          if (!row) throw new Error("资料已不可用或当前账号无权访问。");
          const canRead = list.canReadRaw || list.grantedFileIds !== undefined;
          const downloadable = list.canReadRaw ? !!row.storageKey : list.grantedFileIds?.includes(row.id) === true;
          setCurrent({row, canReadRaw: canRead, downloadable});
          if (!allowRaw || !canRead) return;
          if (downloadable) {
            const response = await fetch("/api/project-files/" + row.id + "/download", {
              signal: controller.signal, credentials: "same-origin", cache: "no-store",
            });
            if (!response.ok) throw new Error("原文件读取失败，请重试");
            content = await response.blob();
          } else if (row.originalFileName || row.fileSha256 || row.sourceType === "file") {
            throw new Error("原文件关联缺失，无法预览");
          } else if (row.contentText) {
            content = new Blob([row.contentText], {type: "text/plain;charset=utf-8"});
          }
        } else if (allowRaw) {
          content = await loadBlob?.();
          if (!content && (item.local || sampleSource?.sourceType === "note"))
            content = await readLibraryBlob(userId, projectId, item.id);
          if (!content && sampleSource?.contentText)
            content = new Blob([sampleSource.contentText], {type: "text/plain;charset=utf-8"});
          if (!content && item.local?.previewContent) {
            if (active) setText(item.local.previewContent);
            return;
          }
          if (!content && item.local) throw new Error("此浏览器中找不到原文件");
        }
        if (!active || !content) return;
        if (
          /\.(md|txt|csv)$/i.test(item.name) ||
          content.type.startsWith("text/plain")
        ) {
          const sample = await content.slice(0, 200000).text();
          if (!active) return;
          setText(sample + (content.size > 200000 ? "\n…" : ""));
        }
        objectURL = URL.createObjectURL(content);
        setUrl(objectURL);
        setBlob(content);
      } catch (e) {
        if (active) {
          setCurrent(undefined);
          setProblem(e instanceof Error ? e.message : "预览失败");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
      controller.abort();
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [
    userId,
    projectId,
    item.id,
    item.name,
    serverId,
    sampleSource,
    item.local,
    allowRaw,
    loadBlob,
    retry,
  ]);
  const image = /\.(png|jpe?g|gif|webp)$/i.test(item.name);
  const pdf = /\.pdf$/i.test(item.name);
  return (
    <Dialog
      open
      onOpenChange={v => {
        if (!v) onClose();
      }}
    >
      <DialogContent className="fl-dialog fl-preview-dialog">
        <DialogTitle className="break-all">{item.name}</DialogTitle>
        <div className="fl-dialog-body">
          <div className="fl-preview-heading">
            <FileIcon name={item.name} />
            <div className="fl-preview-details">
              <span>
                {fileKind(item.name)[2]} · {prettySize(item.size)}
              </span>
              <span>
                {item.uploader} · {materialTime(item.createdAt)}
              </span>
            </div>
            <span className="fl-stage">{item.stage}</span>
          </div>
          {loading && <p>读取中…</p>}
          {problem && (
            <p role="alert">
              {problem}{" "}
              <button onClick={() => setRetry(n => n + 1)}>重试</button>
            </p>
          )}
          {readable && url && image ? (
            <img
              src={url}
              alt={item.name}
              className="mx-auto max-h-[58vh] object-contain"
            />
          ) : readable && url && pdf ? (
            <iframe
              title={item.name}
              src={url}
              sandbox=""
              className="h-[55vh] w-full rounded border"
            />
          ) : readable && text ? (
            <div className="fl-preview-content">
              {text
                .trim()
                .split(/\n\s*\n/)
                .map((block, i) => {
                  const lines = block.split("\n");
                  if (/^#{1,6}\s/.test(lines[0]))
                    return (
                      <section key={i}>
                        <h3>{lines[0].replace(/^#{1,6}\s+/, "")}</h3>
                        {lines.length > 1 && <p>{lines.slice(1).join("\n")}</p>}
                      </section>
                    );
                  if (lines.every(line => /^[-*]\s/.test(line)))
                    return (
                      <ul key={i}>
                        {lines.map((line, j) => (
                          <li key={j}>{line.slice(2)}</li>
                        ))}
                      </ul>
                    );
                  return <p key={i}>{block}</p>;
                })}
            </div>
          ) : (
            !loading && !problem && (
              <p className="py-4 text-slate-600">
                {source?.summary ||
                  (!readable
                    ? "当前账号可查看资料信息。"
                    : blob
                      ? "请下载原文件查看。"
                      : "这份资料暂时没有可预览内容。")}
              </p>
            )
          )}
        </div>
        <DialogFooter>
          {readable &&
            source?.externalUrl &&
            safeURL(source.externalUrl) && (
              <Button asChild variant="outline">
                <a
                  href={safeURL(source.externalUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看来源
                </a>
              </Button>
            )}
          {readable && !loading && !problem && (
            <DownloadOriginalButton
              sourceDocumentId={current?.downloadable ? current.row.id : undefined}
            />
          )}
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
