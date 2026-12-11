import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Button } from "@/components/ui/button";

export function LibraryPdfPreview({
  blob,
  onError,
}: {
  blob: Blob;
  onError: () => void;
}) {
  const [loaded, setLoaded] = useState<{
    blob: Blob;
    document: PDFDocumentProxy;
  } | null>(null);
  const reportError = useEffectEvent(onError);

  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      const [pdfjs, data] = await Promise.all([
        import("pdfjs-dist"),
        blob.arrayBuffer(),
      ]);
      if (!active) return;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      task = pdfjs.getDocument({
        data: new Uint8Array(data),
        isEvalSupported: false,
        stopAtErrors: true,
      });
      const document = await task.promise;
      if (active) setLoaded({ blob, document });
    }
    void load().catch(() => {
      if (active) reportError();
    });
    return () => {
      active = false;
      void task?.destroy().catch(() => {});
    };
  }, [blob]);

  if (!loaded || loaded.blob !== blob)
    return <p role="status">正在读取 PDF…</p>;
  return <PdfPages document={loaded.document} onError={onError} />;
}

function PdfPages({
  document,
  onError,
}: {
  document: PDFDocumentProxy;
  onError: () => void;
}) {
  const [pageNumber, setPageNumber] = useState(1);
  const [paintedPage, setPaintedPage] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reportError = useEffectEvent(onError);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let active = true;
    let renderTask: RenderTask | undefined;
    async function draw(target: HTMLCanvasElement) {
      const page = await document.getPage(pageNumber);
      if (!active) return;
      const bounds = page.getViewport({ scale: 1 });
      const width = target.parentElement?.clientWidth || 640;
      // Fit the panel and bound canvas memory even for unusually large PDF pages.
      const scale = Math.min(
        (width * Math.min(window.devicePixelRatio || 1, 2)) / bounds.width,
        2048 / Math.max(bounds.width, bounds.height)
      );
      const viewport = page.getViewport({ scale });
      target.width = Math.max(1, Math.ceil(viewport.width));
      target.height = Math.max(1, Math.ceil(viewport.height));
      renderTask = page.render({ canvas: target, viewport });
      try {
        await renderTask.promise;
        if (active) setPaintedPage(pageNumber);
      } finally {
        page.cleanup();
      }
    }
    void draw(canvas).catch(() => {
      if (active) reportError();
    });
    return () => {
      active = false;
      renderTask?.cancel();
    };
  }, [document, pageNumber]);

  function goTo(number: number) {
    setPaintedPage(null);
    setPageNumber(number);
  }
  return (
    <div className="space-y-2">
      <nav
        aria-label="PDF 翻页"
        className="flex items-center justify-center gap-3"
      >
        <Button
          variant="outline"
          size="sm"
          disabled={pageNumber === 1}
          onClick={() => goTo(pageNumber - 1)}
        >
          上一页
        </Button>
        <span aria-live="polite">
          第 {pageNumber} / {document.numPages} 页
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={pageNumber >= document.numPages}
          onClick={() => goTo(pageNumber + 1)}
        >
          下一页
        </Button>
      </nav>
      {paintedPage !== pageNumber && <p role="status">正在显示页面…</p>}
      <div className="max-h-[55vh] overflow-auto">
        <canvas
          key={pageNumber}
          ref={canvasRef}
          role="img"
          aria-label={`PDF 第 ${pageNumber} 页`}
          hidden={paintedPage !== pageNumber}
          className="mx-auto h-auto max-w-full"
        />
      </div>
    </div>
  );
}
