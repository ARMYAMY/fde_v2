import { reviewHandoff } from "./reviewHandoff";
import { useEffect, useState } from "react";
import { Bot, CheckCircle2, FileText, Loader2, Sparkles, Upload } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { spreadsheetMessages } from "@contracts/documentParsing";

const ACCEPTED_FILE_TYPES = ".pdf,.docx,.xlsx,.xls,.png,.jpg,.jpeg,.webp";

/**
 * AI主视觉：先给静态深色底（bg-violet-600），再叠加渐变。
 * Edge/Windows 高对比(forced-colors)或任何丢弃 background-image 的环境下仍保留深色底，
 * 避免白字落在白色卡片上（issue #74）。
 */
const AI_HERO_CLASS =
  "rounded-2xl border border-violet-200 bg-violet-600 bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-sm";

/**
 * 提示建议框：使用不透明的静态底色与纯白文字，不用半透明白色叠加 + 近白色文字。
 * 实测旧写法在渐变右端只有约 4.04:1，Edge 下更显发白；静态底色为 7.1:1，并保留可见边框，
 * forced-colors 下边框会被系统色接管，提示框仍有轮廓（issue #74）。
 */
const AI_HINT_CLASS =
  "rounded-xl border border-violet-300 bg-violet-700 px-4 py-2 text-sm font-medium text-white";

export function ProjectAiOrganizerHero({
  canUpload,
  enabled,
  compact = false,
  onUpload,
}: {
  canUpload: boolean;
  enabled: boolean;
  compact?: boolean;
  onUpload: () => void;
}) {
  return (
    <section
      className={`${AI_HERO_CLASS} ${compact ? "p-4" : "p-5"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-violet-100">
            <Sparkles className="h-4 w-4" />
            AI项目助理
          </div>
          <h2 className={`${compact ? "mt-1 text-lg" : "mt-2 text-xl"} font-black`}>
            上传资料，自动整理整个项目
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-violet-100">
            从会议纪要、PRD、方案和交付说明中形成项目概览、需求、决策、计划、任务、进展、风险、关键人和交付建议，统一审核后再写入。
          </p>
        </div>
        {canUpload && enabled ? (
          <Button
            className="bg-white text-violet-700 shadow-sm hover:bg-violet-50"
            onClick={onUpload}
          >
            <Upload className="h-4 w-4" />
            上传资料并让AI整理项目
          </Button>
        ) : (
          <span
            className={AI_HINT_CLASS}
            data-testid="ai-organizer-hint"
            data-variant={!enabled ? "unavailable" : "no-permission"}
          >
            {!enabled ? "AI整理功能暂未向当前账号开放" : "你可以查看结果，上传整理需要项目成员权限"}
          </span>
        )}
      </div>
    </section>
  );
}

export function ProjectAiUploadDialog({
  open,
  onOpenChange,
  projectId,
  projectVersion,
  memoryRevision,
  onChanged,
  onReview,
  ownerLabel,
  canManage,
}: {
  ownerLabel: string;
  canManage: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  projectVersion: number;
  memoryRevision: number;
  onChanged: () => Promise<void>;
  onReview: () => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [summary, setSummary] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const [runId, setRunId] = useState<number | null>(null);
  const [localError, setLocalError] = useState("");
  const organize = trpc.projectMemory.requestProjectOrganize.useMutation();
  const runStatus = trpc.projectMemory.aiRunStatus.useQuery(
    { aiRunId: runId ?? 1 },
    {
      enabled: runId !== null,
      retry: false,
      refetchInterval: query =>
        ["done", "failed", "waiting_review"].includes(
          query.state.data?.run.status ?? ""
        )
          ? false
          : 2500,
    }
  );

  useEffect(() => {
    if (!open) return;
    // 延后到微任务：避免在 effect 同步阶段触发级联渲染（重置语义不变）
    queueMicrotask(() => {
      setFiles([]);
      setSummary("");
      setUploaded(0);
      setRunId(null);
      setLocalError("");
    });
  }, [open]);

  const start = async () => {
    if (!files.length) return;
    setUploading(true);
    setLocalError("");
    setUploaded(0);
    try {
      let nextVersion = projectVersion;
      let nextRevision = memoryRevision;
      const sourceDocumentIds: number[] = [];
      for (const currentFile of files) {
        const body = new FormData();
        body.append("file", currentFile);
        body.append("projectId", String(projectId));
        body.append("expectedProjectVersion", String(nextVersion));
        body.append("title", currentFile.name.replace(/\.[^.]+$/, ""));
        body.append("summary", summary);
        body.append("occurredAt", new Date().toISOString());
        const response = await fetch("/api/project-files/upload", {
          method: "POST",
          body,
        });
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || `上传《${currentFile.name}》失败`);
        sourceDocumentIds.push(result.item.id);
        if (!result.duplicate) {
          nextVersion = result.projectVersion;
          nextRevision = result.memoryRevision;
        }
        setUploaded(current => current + 1);
      }
      const run = await organize.mutateAsync({
        projectId,
        sourceDocumentIds,
        expectedMemoryRevision: nextRevision,
      });
      setRunId(run.id);
      await onChanged();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "上传或AI整理失败");
    } finally {
      setUploading(false);
    }
  };

  const status = runStatus.data?.run.status;
  const finished = status === "done";
  const needsReview = finished && (runStatus.data?.pendingCount ?? 0) > 0;
  const waitingReview = status === "waiting_review";
  const failed = status === "failed";
  const failureMessage = runStatus.data?.run.errorMessage ?? "";
  const excelFailure = Object.values(spreadsheetMessages).some(message => failureMessage.includes(message))
    || failureMessage.includes("未能读取 Excel 附件");
  const analysisFailure = failed && !excelFailure && (runStatus.data?.progress ?? 0) >= 65;
  const canRetry = failed && ![
    spreadsheetMessages.SPREADSHEET_MISSING, spreadsheetMessages.SPREADSHEET_INVALID,
    spreadsheetMessages.SPREADSHEET_CELL_LIMIT, spreadsheetMessages.SPREADSHEET_DENIED,
  ].some(message => failureMessage.includes(message)) && !failureMessage.includes("PDF文件结构无效");
  const retry = async () => {
    const run = runStatus.data?.run;
    if (!run || !canRetry) return;
    setLocalError("");
    try {
      const next = await organize.mutateAsync({ projectId, sourceDocumentIds: run.sourceScopeJson, expectedMemoryRevision: memoryRevision });
      setRunId(next.id);
      if (next.id === run.id) await runStatus.refetch();
      await onChanged();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "重试失败，请稍后再试");
    }
  };
  const busy = uploading || organize.isPending || (runId !== null && !finished && !waitingReview && !failed);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-600 text-white">
              <Bot className="h-5 w-5" />
            </span>
            上传资料并让AI整理项目
          </DialogTitle>
          <DialogDescription className="leading-6">
            一次最多上传20份资料。系统解析后生成建议，由{ownerLabel}或管理员核对并确认后写入项目。
          </DialogDescription>
        </DialogHeader>

        {!runId ? (
          <div className="space-y-4 py-2">
            <label className="flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50 px-5 py-9 text-center hover:bg-violet-100">
              <Upload className="h-7 w-7 text-violet-600" />
              <div>
                <p className="font-semibold text-zinc-900">
                  {files.length ? `已选择 ${files.length} 份资料` : "选择项目资料"}
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  支持PDF、Word、Excel和图片，单份不超过10MB
                </p>
              </div>
              <input
                className="hidden"
                type="file"
                multiple
                accept={ACCEPTED_FILE_TYPES}
                disabled={busy}
                onChange={event =>
                  setFiles(Array.from(event.target.files ?? []).slice(0, 20))
                }
              />
            </label>
            {files.length > 0 && (
              <div className="max-h-44 space-y-2 overflow-y-auto rounded-xl border border-zinc-200 p-3">
                {files.map(file => (
                  <div key={`${file.name}-${file.size}`} className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2 text-zinc-700">
                      <FileText className="h-4 w-4 shrink-0 text-violet-500" />
                      <span className="truncate">{file.name}</span>
                    </span>
                    <span className="shrink-0 text-xs text-zinc-400">
                      {(file.size / 1024 / 1024).toFixed(2)}MB
                    </span>
                  </div>
                ))}
              </div>
            )}
            <Textarea
              placeholder="可选：补充这批资料的背景，帮助AI理解本次整理重点"
              value={summary}
              onChange={event => setSummary(event.target.value)}
            />
          </div>
        ) : (
          <div className="space-y-4 py-3">
            <div className="rounded-2xl border border-violet-200 bg-violet-50 p-5">
              <div className="flex items-center gap-3">
                {finished ? (
                  <CheckCircle2 className="h-6 w-6 text-emerald-600" />
                ) : failed ? (
                  <Bot className="h-6 w-6 text-red-600" />
                ) : (
                  <Loader2 className="h-6 w-6 animate-spin text-violet-600" />
                )}
                <div>
                  <p className="font-semibold text-zinc-900">
                    {finished
                      ? reviewHandoff(canManage, ownerLabel, runStatus.data?.pendingCount)
                      : waitingReview
                        ? "解析结果需要人工确认"
                        : failed
                          ? (excelFailure ? "Excel 解析失败" : analysisFailure ? "资料已解析，AI 整理失败" : "AI整理失败")
                          : "正在解析并整理项目"}
                  </p>
                  <p className="mt-1 text-sm text-zinc-500">
                    {failed
                      ? runStatus.data?.run.errorMessage || "请稍后重试"
                      : `${runStatus.data?.step || "准备资料"} · ${runStatus.data?.progress ?? 0}%`}
                  </p>
                </div>
              </div>
              {!failed && (
                <div className="mt-4 h-2 overflow-hidden rounded-full bg-white">
                  <div
                    className="h-full rounded-full bg-violet-600 transition-all"
                    style={{ width: `${Math.max(4, runStatus.data?.progress ?? 0)}%` }}
                  />
                </div>
              )}
            </div>
            <p className="text-sm leading-6 text-zinc-600">
              已上传 {uploaded || files.length} 份资料。AI结果会按项目概览、需求、决策、阶段、任务、进展、风险、关键人和交付分别进入审核区。
            </p>
          </div>
        )}

        {(localError || organize.error || runStatus.error) && (
          <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {localError || organize.error?.message || runStatus.error?.message}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={uploading}>
            {needsReview && canManage ? "稍后审核" : "关闭"}
          </Button>
          {!runId ? (
            <Button disabled={!files.length || busy} onClick={start}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {uploading ? `正在上传 ${uploaded}/${files.length}` : "上传并开始AI整理"}
            </Button>
          ) : finished ? (
            <Button onClick={onReview}>
              <CheckCircle2 className="h-4 w-4" />
              {needsReview && canManage ? "进入AI审核" : "查看整理结果"}
            </Button>
          ) : canRetry ? (
            <Button disabled={busy} onClick={retry}>使用已上传资料重试</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
