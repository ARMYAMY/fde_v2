import { useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchOriginalDownload } from "./downloadOriginal";

export function DownloadOriginalButton({
  sourceDocumentId,
}: {
  sourceDocumentId?: number;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function download() {
    if (!sourceDocumentId || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const { blob, name } = await fetchOriginalDownload(sourceDocumentId);
      const url = URL.createObjectURL(new File([blob], name, { type: blob.type }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Keep the URL alive until the browser has consumed the download click.
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "下载失败，请重试");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0 space-y-1">
      {sourceDocumentId ? (
        <Button asChild>
          <a
            href={`/api/project-files/${sourceDocumentId}/download`}
            aria-disabled={busy}
            onClick={event => {
              event.preventDefault();
              void download();
            }}
          >
            <Download size={16} />
            {busy ? "正在下载…" : error ? "重试下载原文件" : "下载原文件"}
          </a>
        </Button>
      ) : (
        <>
          <Button disabled><Download size={16} />下载原文件</Button>
          <p className="text-xs text-zinc-500">此资料没有服务端原文件</p>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600">{error}</p>
      )}
    </div>
  );
}
