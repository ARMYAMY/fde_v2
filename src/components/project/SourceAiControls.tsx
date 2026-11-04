import {
  Bot,
  CheckCircle2,
  FileSearch,
  Loader2,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { isInvalidPdfStructure } from "@contracts/documentParsing";

const statusLabel: Record<string, string> = {
  pending: "等待解析",
  ready: "解析完成",
  confirmed: "已确认解析",
  needs_review: "需要人工确认",
  failed: "解析失败",
};

export function SourceAiControls({
  projectId,
  sourceDocumentId,
  canView,
  canManage,
  parseEnabled,
  aiEnabled,
}: {
  projectId: number;
  sourceDocumentId: number;
  canView: boolean;
  canManage: boolean;
  parseEnabled: boolean;
  aiEnabled: boolean;
}) {
  const utils = trpc.useUtils();
  const status = trpc.projectMemory.parseStatus.useQuery(
    { sourceDocumentId },
    {
      enabled: parseEnabled && canView,
      retry: false,
      refetchInterval: query =>
        query.state.data?.status === "pending" ? 3000 : false,
    }
  );
  const requestParse = trpc.projectMemory.requestParse.useMutation({
    onSuccess: () =>
      utils.projectMemory.parseStatus.invalidate({ sourceDocumentId }),
  });
  const confirm = trpc.projectMemory.confirmParse.useMutation({
    onSuccess: () =>
      utils.projectMemory.parseStatus.invalidate({ sourceDocumentId }),
  });
  const analyze = trpc.projectMemory.requestAiAnalysis.useMutation();
  if (!canView || !parseEnabled) return null;
  const extraction = status.data;
  const invalidPdf = isInvalidPdfStructure(extraction?.errorCode);
  const ready =
    extraction?.status === "ready" || extraction?.status === "confirmed";
  return (
    <div className="mt-3 rounded-lg border border-violet-100 bg-violet-50/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <FileSearch className="h-4 w-4 text-violet-600" />
        <span className="text-xs font-semibold text-violet-800">
          本地资料解析
        </span>
        {extraction && (
          <Badge variant="secondary">
            {invalidPdf ? "需要更换文件" : statusLabel[extraction.status] ?? extraction.status}
          </Badge>
        )}
        {extraction?.confidence != null && (
          <Badge variant="outline">OCR {extraction.confidence}%</Badge>
        )}
      </div>
      {extraction?.errorMessage && (
        <p className="mt-2 text-xs text-red-600">{extraction.errorMessage}</p>
      )}
      {extraction?.contentText && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-slate-600">
            预览解析正文（{extraction.characterCount}字）
          </summary>
          <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap rounded bg-white p-2 text-xs text-slate-600">
            {extraction.contentText.slice(0, 3000)}
            {extraction.contentText.length > 3000 ? "…" : ""}
          </pre>
        </details>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {canManage && !extraction && (
          <Button
            size="sm"
            variant="outline"
            disabled={requestParse.isPending}
            onClick={() => requestParse.mutate({ sourceDocumentId })}
          >
            {requestParse.isPending ? (
              <Loader2 className="animate-spin" />
            ) : (
              <FileSearch />
            )}
            解析正文
          </Button>
        )}
        {canManage && extraction?.status === "failed" && !invalidPdf && (
          <Button
            size="sm"
            variant="outline"
            disabled={requestParse.isPending}
            onClick={() => requestParse.mutate({ sourceDocumentId })}
          >
            <RotateCcw />
            重新解析
          </Button>
        )}
        {canManage && extraction?.status === "needs_review" && (
          <Button
            size="sm"
            variant="outline"
            disabled={confirm.isPending}
            onClick={() => confirm.mutate({ extractionId: extraction.id })}
          >
            <ShieldAlert />
            确认解析结果可用
          </Button>
        )}
        {canManage && ready && aiEnabled && (
          <Button
            size="sm"
            disabled={analyze.isPending}
            onClick={() =>
              analyze.mutate({
                projectId,
                sourceDocumentIds: [sourceDocumentId],
              })
            }
          >
            <Bot />
            生成AI候选
          </Button>
        )}
        {analyze.isSuccess && (
          <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
            <CheckCircle2 className="h-3 w-3" />
            分析任务已提交
          </span>
        )}
      </div>
      {(requestParse.error ||
        confirm.error ||
        analyze.error ||
        status.error) && (
        <p className="mt-2 text-xs text-red-600">
          {requestParse.error?.message ||
            confirm.error?.message ||
            analyze.error?.message ||
            status.error?.message}
        </p>
      )}
    </div>
  );
}
