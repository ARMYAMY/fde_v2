import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { libraryDisplayName, libraryStage } from "../../../../domain/project/libraryMetadata";
import { trpc } from "@/providers/trpc";
import {
  fileKind,
  materialTime,
  prettySize,
  safeURL,
  type Material,
  type Source,
} from "@/components/project/fusion/LibraryData";
import { DownloadOriginalButton } from "./DownloadOriginalButton";
import { fetchOriginalDownload, OriginalReadError } from "./downloadOriginal";
import { previewFormat, previewText } from "./previewFormat";
import { LibraryPdfPreview } from "./LibraryPdfPreview";

type Content =
  | { kind: "loading" }
  | { kind: "info"; message: string; body?: string; external?: string }
  | { kind: "error"; message: string }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "image" | "audio"; url: string }
  | { kind: "pdf"; blob: Blob }
  | { kind: "download"; format: string };

export function LibraryPreview({
  item,
  projectId,
  sample,
  allowRaw,
  onClose,
}: {
  item: Material;
  projectId: number;
  sample: boolean;
  allowRaw: boolean;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const sourceId = item.source?.id;
  const [source, setSource] = useState<Source>();
  const [content, setContent] = useState<Content>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [canDownload, setCanDownload] = useState(false);
  const mediaError = useCallback(
    () =>
      setContent({
        kind: "error",
        message: "文件无法显示或播放，请重试或下载原文件。",
      }),
    []
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url = "";
    async function open() {
      setContent({ kind: "loading" });
      setSource(undefined);
      setCanDownload(false);
      if (!sourceId || sample) {
        setContent({
          kind: "info",
          message: sample
            ? "样例资料没有服务端原文件。"
            : "这条历史记录只保存在原浏览器，没有可预览的服务端原件。",
        });
        return;
      }
      try {
        const list = await utils.client.projectMemory.listSources.query(
          { projectId, includeArchived: false },
          { signal }
        );
        if (signal.aborted) return;
        const row = list.items.find(
          record => record.id === sourceId && record.projectId === projectId
        );
        if (!row) throw new Error("该资料已不可用或当前账号无权访问。");
        setSource(row);
        const grant = list.grantedFileIds;
        if (!allowRaw || (!list.canReadRaw && grant === undefined)) {
          setContent({
            kind: "info",
            message: "当前账号仅可查看资料信息。",
            body: row.summary || undefined,
          });
          return;
        }
        const downloadable = list.canReadRaw ? !!row.storageKey : grant?.includes(row.id) === true;
        if (!downloadable) {
          const history =
            !row.originalFileName &&
            !row.fileSha256 &&
            row.sourceType !== "file" &&
            row.contentText;
          setContent({
            kind: "info",
            message: history
              ? "历史资料正文（没有服务端原文件）"
              : "此资料没有可预览的服务端原文件。",
            body: history || row.summary || undefined,
            external: row.externalUrl ? safeURL(row.externalUrl) : undefined,
          });
          return;
        }
        const { blob, name } = await fetchOriginalDownload(row.id, signal);
        if (signal.aborted) return;
        const kind = previewFormat(name, blob.type);
        setCanDownload(true);
        if (kind === "text") {
          const decoded = await previewText(blob);
          if (!signal.aborted) setContent({ kind, ...decoded });
        } else if (kind === "image" || kind === "audio") {
          url = URL.createObjectURL(blob);
          setContent({ kind, url });
        } else if (kind === "pdf") {
          setContent({ kind, blob });
        } else {
          setContent({ kind, format: fileKind(name)[2] });
        }
      } catch (error) {
        if (signal.aborted) return;
        const gone = error instanceof OriginalReadError && error.status === 404;
        setContent({
          kind: "error",
          message:
            (gone ? "原文件不可用。" : "") +
            (error instanceof Error ? error.message : "读取失败，请重试。"),
        });
      }
    }
    void open();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [sourceId, projectId, allowRaw, utils, sample, attempt]);

  const originalName =
    source?.originalFileName || item.source?.originalFileName || item.name;
  const title = source ? libraryDisplayName(source.title, source.originalFileName) : item.name;
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="fl-dialog fl-preview-dialog">
        <DialogTitle className="break-all">{title}</DialogTitle>
        <div className="fl-dialog-body">
          <div className="fl-preview-heading">
            <div className="fl-preview-details">
              <span>
                {fileKind(originalName)[2]} ·{" "}
                {prettySize(source ? source.fileSize : item.size)}
              </span>
              <span>
                {item.uploader} ·{" "}
                {materialTime(
                  source
                    ? new Date(
                        source.createdAt ?? source.occurredAt
                      ).toISOString()
                    : item.createdAt
                )}
              </span>
            </div>
            <span className="fl-stage">
              {source ? libraryStage(source.materialStage) : item.stage}
            </span>
          </div>
          {content.kind === "loading" && <p role="status">正在读取资料…</p>}
          {content.kind === "error" && (
            <div role="alert">
              {content.message}{" "}
              <Button variant="outline" onClick={() => setAttempt(i => i + 1)}>
                重试
              </Button>
            </div>
          )}
          {content.kind === "info" && (
            <>
              <p>{content.message}</p>
              {content.body && (
                <pre className="whitespace-pre-wrap break-words">
                  {content.body}
                </pre>
              )}
              {content.external && (
                <a
                  href={content.external}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看来源
                </a>
              )}
            </>
          )}
          {content.kind === "download" && (
            <p>{content.format}暂不支持在线预览，请下载原文件查看。</p>
          )}
          {content.kind === "text" && (
            <>
              <pre className="fl-preview-content whitespace-pre-wrap break-words">
                {content.text}
              </pre>
              {content.truncated && (
                <p>仅展示前 200 KB，请下载原文件阅读完整内容。</p>
              )}
            </>
          )}
          {content.kind === "pdf" && (
            <LibraryPdfPreview blob={content.blob} onError={mediaError} />
          )}
          {content.kind === "image" && (
            <img
              src={content.url}
              alt={title}
              onError={mediaError}
              className="mx-auto max-h-[58vh] max-w-full object-contain"
            />
          )}
          {content.kind === "audio" && (
            <audio
              src={content.url}
              controls
              preload="metadata"
              onError={mediaError}
              aria-label={title}
              className="w-full"
            />
          )}
        </div>
        <DialogFooter>
          {allowRaw && sourceId && canDownload && (
            <DownloadOriginalButton sourceDocumentId={sourceId} />
          )}
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
