/**
 * 中台数据目录：知识库文件（列表/上传/预览/删除/深链）+ 记忆库条目（查询/纠错/删除）+ 沉淀任务。
 * 只读平台数据，不落本地库；所有写操作由管理员触发并写 audit_logs。
 */
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, CheckCircle2, Database, Download, ExternalLink, Eye, FileText, Loader2, Pencil, RefreshCw, Trash2, Upload } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useConfirm } from "@/components/common/AppConfirm";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  SettingsSectionHeading,
  SettingsStatusBadge,
  settingsCardClass,
  settingsDangerButton,
  settingsInputClass,
  settingsOutlineButton,
  settingsPrimaryButton,
  type SettingsBadgeTone,
} from "./settingsUi";

type Props = { isAdmin: boolean };

type MemoryEditState = { memoryId: string; content: string; type: string } | null;
type MemoryJobView = {
  id: number;
  jobKey: string;
  sourceType: string;
  quoteId: number | null;
  contractId: number | null;
  revisionNo: number | null;
  triggerStatus: string;
  status: string;
  attempts: number;
  lastError: string | null;
  requestId: string | null;
  responseBrief: string | null;
} | null;

function formatBytes(value: number | null): string {
  if (!value || value <= 0) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(value: number | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function fileBadge(status: string): { tone: SettingsBadgeTone; text: string } {
  if (status === "SUCCESS") return { tone: "ok", text: "已解析" };
  if (status === "RUNNING") return { tone: "neutral", text: "解析中" };
  if (status === "ERROR") return { tone: "error", text: "解析失败" };
  return { tone: "neutral", text: status || "未知" };
}

function jobBadge(status: string): { tone: SettingsBadgeTone; text: string } {
  if (status === "submitted") return { tone: "ok", text: "已提交" };
  if (status === "failed") return { tone: "error", text: "失败" };
  if (status === "submitting") return { tone: "neutral", text: "提交中" };
  return { tone: "neutral", text: "待提交" };
}

function jobTarget(job: { sourceType: string; quoteId: number | null; contractId: number | null; triggerStatus: string; revisionNo: number | null }): string {
  if (job.sourceType === "quote") return `报价 #${job.quoteId ?? "?"} · 修订 ${job.revisionNo ?? "?"} · ${job.triggerStatus}`;
  return `合同 #${job.contractId ?? "?"} · ${job.triggerStatus}`;
}

const FILE_PAGE_SIZE = 20;
const MEMORY_PAGE_SIZE = 20;

function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/** 来源内分页：上一页/下一页 + 页码，移动端可换行，不产生横向溢出。 */
function Pager({
  page,
  total,
  pageSize,
  loading,
  onChange,
}: {
  page: number;
  total: number;
  pageSize: number;
  loading: boolean;
  onChange: (page: number) => void;
}) {
  const pages = pageCount(total, pageSize);
  const safePage = Math.min(page, pages);
  // 页码超出范围（例如外部删除导致总数变小）时仍保留「上一页」，让用户能回到有效页。
  if (pages <= 1 && page <= 1) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
      <p className="text-[11px] tabular-nums text-zinc-500">
        第 {safePage} / {pages} 页 · 共 {total} 条
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onChange(Math.max(1, safePage - 1))}
          disabled={loading || page <= 1}
          className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}
        >
          上一页
        </button>
        <button
          type="button"
          onClick={() => onChange(Math.min(pages, safePage + 1))}
          disabled={loading || safePage >= pages}
          className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}
        >
          下一页
        </button>
      </div>
    </div>
  );
}

function SourceSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: Array<{ id: string; label: string }>;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  if (options.length <= 1) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <span className="text-[11px] text-zinc-500">{label}</span>
      <select
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
        aria-label={label}
        className={cn(settingsInputClass, "h-8 w-auto max-w-full text-xs")}
      >
        {options.map(option => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </select>
    </div>
  );
}

export function DataDirectoryCard({ isAdmin }: Props) {
  const confirmDialog = useConfirm();
  const utils = trpc.useUtils();
  const fileInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"ok" | "error">("ok");
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<{ name: string; text: string | null; truncated: boolean; contentType: string; bytes: number } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [editMemory, setEditMemory] = useState<MemoryEditState>(null);
  const [jobDetail, setJobDetail] = useState<MemoryJobView>(null);
  const [knowledgeSourceId, setKnowledgeSourceId] = useState("");
  const [memorySourceId, setMemorySourceId] = useState("");
  const [filePage, setFilePage] = useState(1);
  const [memoryPage, setMemoryPage] = useState(1);

  const status = trpc.openjiuwenData.status.useQuery(undefined, {
    enabled: isAdmin,
    retry: false,
    refetchOnMount: "always",
    refetchInterval: 60_000,
  });
  const data = status.data;
  const knowledgeTargets = data?.knowledgeBases?.length
    ? data.knowledgeBases
    : data?.knowledgeId ? [{ id: data.knowledgeId, label: "知识库 1" }] : [];
  const memoryTargets = data?.memoryRepositories?.length
    ? data.memoryRepositories
    : data?.memoryRepositoryId ? [{ id: data.memoryRepositoryId, label: "记忆库 1" }] : [];
  const selectedKnowledgeId = knowledgeTargets.find(item => item.id === knowledgeSourceId)?.id ?? knowledgeTargets[0]?.id ?? "";
  const selectedMemoryId = memoryTargets.find(item => item.id === memorySourceId)?.id ?? memoryTargets[0]?.id ?? "";
  const knowledgeReady = !!data?.enabled && !!data.configured && !!selectedKnowledgeId;
  const memoryReady = !!data?.enabled && !!data.configured && !!selectedMemoryId;

  const filesQuery = trpc.openjiuwenData.knowledgeFiles.useQuery(
    { knowledgeId: selectedKnowledgeId || undefined, offset: (filePage - 1) * FILE_PAGE_SIZE, limit: FILE_PAGE_SIZE },
    {
      enabled: isAdmin && knowledgeReady,
      retry: false,
      staleTime: 0,
      refetchOnMount: "always",
      refetchInterval: query => {
        const list = query.state.data?.files ?? [];
        return list.some(file => file.status === "RUNNING") ? 3000 : 60_000;
      },
    }
  );
  const memoriesQuery = trpc.openjiuwenData.memories.useQuery(
    { repoId: selectedMemoryId || undefined, pageNum: memoryPage, pageSize: MEMORY_PAGE_SIZE },
    {
      enabled: isAdmin && memoryReady,
      retry: false,
      staleTime: 0,
      refetchOnMount: "always",
      refetchInterval: 60_000,
    },
  );
  const jobsQuery = trpc.openjiuwenData.memoryJobs.useQuery(
    { limit: 10 },
    { enabled: isAdmin && !!data?.autoMemoryEnabled, retry: false, refetchInterval: 60_000 },
  );

  const notify = (nextTone: "ok" | "error", text: string) => { setTone(nextTone); setMessage(text); };

  const deleteFile = trpc.openjiuwenData.deleteKnowledgeFile.useMutation({
    onError: error => notify("error", error.message),
    onSuccess: () => {
      notify("ok", "文件已从中台知识库删除。");
      setFilePage(1);
      void utils.openjiuwenData.knowledgeFiles.invalidate();
    },
  });
  const updateMemory = trpc.openjiuwenData.updateMemory.useMutation({
    onError: error => notify("error", error.message),
    onSuccess: () => {
      notify("ok", "记忆条目已更新（PUT 只改已有条目）。");
      setEditMemory(null);
      void utils.openjiuwenData.memories.invalidate();
    },
  });
  const deleteMemories = trpc.openjiuwenData.deleteMemories.useMutation({
    onError: error => notify("error", error.message),
    onSuccess: () => {
      notify("ok", "记忆条目已删除。");
      setMemoryPage(1);
      void utils.openjiuwenData.memories.invalidate();
    },
  });
  const retryMemoryJob = trpc.openjiuwenData.retryMemoryJob.useMutation({
    onError: error => notify("error", error.message),
    onSuccess: result => {
      notify(result.ok ? "ok" : "error", result.ok ? "任务已重新入队。" : "当前状态不支持重试。");
      void utils.openjiuwenData.memoryJobs.invalidate();
      void utils.openjiuwenData.memories.invalidate();
    },
  });

  const gateway = data?.gateway ?? "";
  const selectedKnowledge = knowledgeTargets.find(item => item.id === selectedKnowledgeId);
  const knowledgeHref = selectedKnowledgeId
    ? `${gateway}/openjiuwen/#/home/knowledge-center/knowledge/${encodeURIComponent(selectedKnowledgeId)}?workspace_id=${encodeURIComponent(data?.workspaceId ?? "")}&display_name=${encodeURIComponent(selectedKnowledge?.label ?? "知识库")}&id=${encodeURIComponent(selectedKnowledgeId)}`
    : "";
  const memoryHref = gateway ? `${gateway}/openjiuwen/#/home/agent-center/library-home?tabId=memoryLib` : "";

  const fileSummary = useMemo(() => {
    const files = filesQuery.data?.files ?? [];
    return { total: filesQuery.data?.count ?? files.length, failed: files.filter(file => file.status === "ERROR").length };
  }, [filesQuery.data]);
  if (!isAdmin) return null;

  const handleUpload = async (file: File) => {
    setUploading(true);
    setMessage("");
    try {
      const token = localStorage.getItem("ai_fde_token");
      const form = new FormData();
      form.append("file", file);
      if (selectedKnowledgeId) form.append("knowledgeId", selectedKnowledgeId);
      const response = await fetch("/api/openjiuwen-data/knowledge/upload", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: form,
        credentials: "include",
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; fileId?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? `上传失败（HTTP ${response.status}）`);
      notify("ok", `已上传「${file.name}」，平台正在异步解析；状态会自动刷新。`);
      setFilePage(1);
      void utils.openjiuwenData.knowledgeFiles.invalidate();
    } catch (error) {
      notify("error", (error as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const handlePreview = async (file: { fileId: string; name: string }) => {
    setPreviewLoading(true);
    try {
      const result = await utils.openjiuwenData.knowledgeFilePreview.fetch({ knowledgeId: selectedKnowledgeId, fileId: file.fileId, fileName: file.name });
      setPreview({ name: file.name, ...result });
    } catch (error) {
      notify("error", (error as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDeleteFile = async (file: { fileId: string; name: string }) => {
    const ok = await confirmDialog({
      title: "删除中台知识库文件？",
      description: `「${file.name}」将从 openJiuwen 知识库删除，FDE 本地不受影响。`,
      confirmLabel: "确认删除",
      tone: "danger",
    });
    if (ok) deleteFile.mutate({ knowledgeId: selectedKnowledgeId, fileId: file.fileId });
  };

  const handleDownload = async (file: { fileId: string; name: string }) => {
    try {
      const result = await utils.openjiuwenData.knowledgeFileDownload.fetch({ knowledgeId: selectedKnowledgeId, fileId: file.fileId, fileName: file.name });
      const binary = atob(result.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: result.contentType || "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = result.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      notify("error", (error as Error).message);
    }
  };

  const handleDeleteMemory = async (memory: { memoryId: string; content: string }) => {
    const ok = await confirmDialog({
      title: "删除中台记忆条目？",
      description: memory.content.slice(0, 80),
      confirmLabel: "确认删除",
      tone: "danger",
    });
    if (ok) deleteMemories.mutate({ repoId: selectedMemoryId, memoryIds: [memory.memoryId] });
  };

  const blocked = !data?.enabled
    ? "中台数据目录功能当前未启用，请联系管理员确认 FEATURE_OPENJIUWEN_DATA。"
    : !data?.configured
      ? "AI 中台尚未配置，先到「设置」Tab 完成接入参数并保存。"
      : !knowledgeTargets.length && !memoryTargets.length
        ? "尚未挂载知识库 / 记忆库，先到「设置」Tab → 数据连接勾选来源并保存。"
        : "";
  const statusLoading = status.isLoading && !data;
  const statusError = status.error?.message ?? "";

  return (
    <section aria-label="中台数据目录" className={settingsCardClass}>
      <header className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
            <Database className="size-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-zinc-900">中台数据目录</h2>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
              知识库文件与记忆条目都在 openJiuwen；页面打开自动刷新，解析中文件 3 秒轮询，其余 60 秒。
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {data?.enabled && data.configured && (
            <SettingsStatusBadge tone="ok" text={`知识库 ${fileSummary.total} 个文件${fileSummary.failed ? ` · 本页 ${fileSummary.failed} 失败` : ""}`} />
          )}
          <button
            type="button"
            onClick={() => { void utils.openjiuwenData.invalidate(); }}
            disabled={status.isFetching}
            className={cn(settingsOutlineButton, "h-8 px-3 text-xs")}
          >
            {status.isFetching ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
            刷新
          </button>
        </div>
      </header>

      {message && (
        <div className="px-5 pb-3">
          <p role={tone === "ok" ? "status" : "alert"} className={cn("flex items-start gap-1.5 text-xs leading-5", tone === "ok" ? "text-zinc-600" : "text-red-700")}>
            {tone === "ok" ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />}
            {message}
          </p>
        </div>
      )}

      {statusLoading ? (
        <div className="border-t border-zinc-100 px-5 py-6">
          <p role="status" className="flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />正在读取中台数据状态…</p>
        </div>
      ) : statusError ? (
        <div className="border-t border-zinc-100 px-5 py-6">
          <p role="alert" className="rounded-xl border border-red-100 bg-red-50/60 px-4 py-3 text-xs leading-5 text-red-700">读取中台数据状态失败：{statusError}</p>
        </div>
      ) : blocked ? (
        <div className="border-t border-zinc-100 px-5 py-6">
          <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-center text-xs text-zinc-500">
            {blocked}
            {(data?.configured && (!knowledgeTargets.length || !memoryTargets.length)) && (
              <span className="mt-2 block">
                <Link to="/ai-middle?tab=settings" className="font-medium text-red-600 underline underline-offset-2 hover:text-red-700">去设置挂载数据来源</Link>
              </span>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* 知识库文件 */}
          <div className="border-t border-zinc-100 px-5 py-4">
            <SettingsSectionHeading
              title="知识库文件"
              note="完整文档才进知识库；结构化结论走记忆库。上传后平台异步解析，ERROR 文件建议删除重传。"
              action={(
                <div className="flex items-center gap-2">
                  {knowledgeHref && (
                    <a href={knowledgeHref} target="_blank" rel="noreferrer" className={cn(settingsOutlineButton, "h-8 px-3 text-xs")}>
                      <ExternalLink className="size-3.5" aria-hidden />打开知识库
                    </a>
                  )}
                  <button type="button" onClick={() => fileInput.current?.click()} disabled={uploading} className={cn(settingsPrimaryButton, "h-8 px-3 text-xs")}>
                    {uploading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Upload className="size-3.5" aria-hidden />}上传文档
                  </button>
                  <input
                    ref={fileInput}
                    type="file"
                    className="hidden"
                    accept=".pdf,.docx,.pptx,.xlsx,.csv,.txt,.md,.markdown,.png,.jpg,.jpeg"
                    onChange={event => {
                      const file = event.target.files?.[0];
                      if (file) void handleUpload(file);
                    }}
                  />
                </div>
              )}
            />
            {!knowledgeTargets.length ? (
              <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-center text-xs text-zinc-500">知识库 ID 未配置，先在「数据连接」填写。</div>
            ) : (
              <SourceSelect
                label="知识库来源"
                value={selectedKnowledgeId}
                options={knowledgeTargets}
                onChange={id => { setKnowledgeSourceId(id); setFilePage(1); }}
                disabled={filesQuery.isFetching}
              />
            )}
            {!knowledgeTargets.length ? null : filesQuery.isLoading ? (
              <p role="status" className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />读取中…</p>
            ) : filesQuery.error ? (
              <p role="alert" className="mt-3 text-xs text-red-700">{filesQuery.error.message}</p>
            ) : (filesQuery.data?.files.length ?? 0) === 0 ? (
              <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-center text-xs text-zinc-500">
                {(filesQuery.data?.count ?? 0) > 0 ? "本页没有文件，请返回上一页。" : "知识库暂无文件，可上传第一份资料。"}
              </div>
            ) : (
              <>
                <ul className="mt-3 divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200">
                  {filesQuery.data?.files.map(file => {
                    const badge = fileBadge(file.status);
                    return (
                      <li key={file.fileId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          <FileText className="mt-0.5 size-4 shrink-0 text-zinc-400" aria-hidden />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-zinc-800" title={file.name}>{file.name}</p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
                              <span className="uppercase">{file.type || "未知"}</span>
                              <span>{formatBytes(file.size)}</span>
                              <span>{formatTime(file.updatedAtMs ?? file.createdAtMs)}</span>
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <SettingsStatusBadge tone={badge.tone} text={badge.text} />
                          <button type="button" onClick={() => void handlePreview(file)} disabled={previewLoading} className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}>预览</button>
                          <button type="button" onClick={() => void handleDownload(file)} className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}>
                            <Download className="size-3" aria-hidden />下载
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteFile(file)}
                            disabled={deleteFile.isPending}
                            className={cn(settingsDangerButton, "h-7 px-2 text-[11px]")}
                          >
                            <Trash2 className="size-3" aria-hidden />删除
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {!filesQuery.isLoading && !filesQuery.error && (fileSummary.total > 0 || filePage > 1) && (
              <Pager page={filePage} total={fileSummary.total} pageSize={FILE_PAGE_SIZE} loading={filesQuery.isFetching} onChange={setFilePage} />
            )}
          </div>

          {/* 记忆库条目 */}
          <div className="border-t border-zinc-100 px-5 py-4">
            <SettingsSectionHeading
              title="记忆库条目"
              note={memoriesQuery.data?.via === "bridge"
                ? "平台记忆按用户隔离；当前通过只读桥接读取运行账号空间，只能查看，纠错/删除需平台侧支持。"
                : "平台只允许通过绑定记忆库的智能体会话新增；这里只能纠错更新或删除，不能直接新建。"}
              action={memoryHref ? (
                <a href={memoryHref} target="_blank" rel="noreferrer" className={cn(settingsOutlineButton, "h-8 px-3 text-xs")}>
                  <ExternalLink className="size-3.5" aria-hidden />打开记忆库
                </a>
              ) : undefined}
            />
            {!memoryTargets.length ? (
              <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-center text-xs text-zinc-500">记忆库 ID 未配置，先在「数据连接」填写。</div>
            ) : (
              <SourceSelect
                label="记忆库来源"
                value={selectedMemoryId}
                options={memoryTargets}
                onChange={id => { setMemorySourceId(id); setMemoryPage(1); }}
                disabled={memoriesQuery.isFetching}
              />
            )}
            {!memoryTargets.length ? null : memoriesQuery.isLoading ? (
              <p role="status" className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />读取中…</p>
            ) : memoriesQuery.error ? (
              <p role="alert" className="mt-3 text-xs text-red-700">{memoriesQuery.error.message}</p>
            ) : (memoriesQuery.data?.memories.length ?? 0) === 0 ? (
              <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-center text-xs text-zinc-500">
                {(memoriesQuery.data?.total ?? 0) > 0
                  ? "本页没有条目，请返回上一页。"
                  : "记忆库暂无条目。平台记忆按用户隔离，FDE 服务账号列不到运行账号的条目；FDE 写入结果可在下方「最近沉淀任务」查看，智能体对话中可召回。"}
              </div>
            ) : (
              <>
                <ul className="mt-3 divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200">
                  {memoriesQuery.data?.memories.map(memory => (
                    <li key={memory.memoryId} className="px-3 py-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-5 text-zinc-700">{memory.content || "（空内容）"}</p>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {memoriesQuery.data?.via === "bridge" ? (
                            <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[10px] text-zinc-500">只读桥接</span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditMemory({ memoryId: memory.memoryId, content: memory.content, type: memory.type })}
                                className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}
                              >
                                <Pencil className="size-3" aria-hidden />纠错
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteMemory(memory)}
                                disabled={deleteMemories.isPending}
                                className={cn(settingsDangerButton, "h-7 px-2 text-[11px]")}
                              >
                                <Trash2 className="size-3" aria-hidden />删除
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-500">{memory.type} · {formatTime(memory.updatedAtMs)}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {!memoriesQuery.isLoading && !memoriesQuery.error && ((memoriesQuery.data?.total ?? 0) > 0 || memoryPage > 1) && (
              <Pager page={memoryPage} total={memoriesQuery.data?.total ?? 0} pageSize={MEMORY_PAGE_SIZE} loading={memoriesQuery.isFetching} onChange={setMemoryPage} />
            )}
          </div>

          {/* 沉淀任务 */}
          {data?.autoMemoryEnabled && (
            <div className="border-t border-zinc-100 px-5 py-4">
              <SettingsSectionHeading
                title="最近沉淀任务"
                note="报价发送/成交/丢单/过期/归档、合同定稿/签署后自动提交；平台异步萃取约需 10 分钟。"
              />
              {jobsQuery.error ? (
                <p role="alert" className="mt-3 text-xs text-red-700">{jobsQuery.error.message}</p>
              ) : (jobsQuery.data?.jobs.length ?? 0) === 0 ? (
                <p className="mt-3 text-xs text-zinc-500">暂无沉淀任务。</p>
              ) : (
                <ul className="mt-3 divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200">
                  {jobsQuery.data?.jobs.map(job => {
                    const badge = jobBadge(job.status);
                    return (
                      <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs text-zinc-700">{jobTarget(job)}</p>
                          <p className="mt-0.5 text-[11px] text-zinc-500">
                            {job.status === "failed" ? job.lastError ?? "失败" : job.responseBrief ?? `尝试 ${job.attempts} 次`}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <SettingsStatusBadge tone={badge.tone} text={badge.text} />
                          {job.responseBrief && (
                            <button
                              type="button"
                              onClick={() => setJobDetail(job)}
                              className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}
                            >
                              <Eye className="size-3" aria-hidden />查看
                            </button>
                          )}
                          {(job.status === "failed" || job.status === "submitted") && (
                            <button
                              type="button"
                              onClick={async () => {
                                if (job.status === "submitted") {
                                  const ok = await confirmDialog({
                                    title: "重新提交已成功的沉淀任务？",
                                    description: "平台萃取约需 10 分钟；重复提交可能产生重复记忆，确认平台确实没有生成条目后再操作。",
                                    confirmLabel: "确认重投",
                                    tone: "danger",
                                  });
                                  if (!ok) return;
                                }
                                retryMemoryJob.mutate({ jobId: job.id });
                              }}
                              disabled={retryMemoryJob.isPending}
                              className={cn(settingsOutlineButton, "h-7 px-2 text-[11px]")}
                            >
                              <RefreshCw className="size-3" aria-hidden />重试
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      <Dialog open={!!preview} onOpenChange={open => { if (!open) setPreview(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="truncate text-sm">{preview?.name ?? "文件预览"}</DialogTitle>
            <DialogDescription className="text-xs">
              {preview?.text == null
                ? `该类型不支持文本预览（${preview?.contentType ?? "未知"}，${formatBytes(preview?.bytes ?? 0)}）。`
                : /\.(xlsx|xls)$/i.test(preview.name)
                  ? `第一个工作表${preview.truncated ? "（仅展示前 30 行 / 8 列）" : ""} · ${formatBytes(preview.bytes)}`
                  : /\.pdf$/i.test(preview.name)
                    ? `PDF 文本${preview.truncated ? "（仅展示前 5 页，超长已截断）" : ""} · ${formatBytes(preview.bytes)}`
                    : `${preview.truncated ? "仅展示前 20000 字" : "文本内容"} · ${formatBytes(preview.bytes)}`}
            </DialogDescription>
          </DialogHeader>
          {preview?.text != null ? (
            <textarea readOnly value={preview.text} rows={16} className="w-full rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono text-xs text-zinc-700" />
          ) : (
            <div className="rounded-lg border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-6 text-center text-xs text-zinc-500">
              <Eye className="mx-auto mb-2 size-4 text-zinc-400" aria-hidden />
              二进制文件请在 openJiuwen 知识库中查看或下载。
            </div>
          )}
          <DialogFooter>
            <button type="button" onClick={() => setPreview(null)} className={settingsOutlineButton}>关闭</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editMemory} onOpenChange={open => { if (!open) setEditMemory(null); }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-sm">纠正记忆口径</DialogTitle>
            <DialogDescription className="text-xs">只更新已有条目（PUT）；不会新建记忆，也不会改知识库文件。</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label htmlFor="memory-content" className="block text-xs font-medium text-zinc-700">记忆内容</label>
            <textarea
              id="memory-content"
              value={editMemory?.content ?? ""}
              onChange={event => setEditMemory(current => current ? { ...current, content: event.target.value } : current)}
              rows={8}
              className="w-full rounded-lg border border-zinc-200 bg-white p-3 text-xs leading-5 text-zinc-800 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100"
            />
            <p className="text-[11px] text-zinc-500">memory_id：{editMemory?.memoryId ?? "—"} · 类型：{editMemory?.type ?? "—"}</p>
          </div>
          <DialogFooter>
            <button type="button" onClick={() => setEditMemory(null)} className={settingsOutlineButton}>取消</button>
            <button
              type="button"
              onClick={() => {
                if (!editMemory) return;
                if (!editMemory.content.trim()) { notify("error", "记忆内容不能为空"); return; }
                updateMemory.mutate({ repoId: selectedMemoryId, memoryId: editMemory.memoryId, content: editMemory.content, type: editMemory.type });
              }}
              disabled={updateMemory.isPending}
              className={settingsPrimaryButton}
            >
              {updateMemory.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}保存
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!jobDetail} onOpenChange={open => { if (!open) setJobDetail(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm">沉淀任务 #{jobDetail?.id ?? "—"}</DialogTitle>
            <DialogDescription className="text-xs">
              {jobDetail ? `${jobTarget(jobDetail)} · ${jobDetail.status} · 尝试 ${jobDetail.attempts} 次` : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-[11px] text-zinc-500">request_id：{jobDetail?.requestId ?? "—"} · job_key：{jobDetail?.jobKey ?? "—"}</p>
            <textarea
              readOnly
              rows={10}
              value={jobDetail?.responseBrief ?? jobDetail?.lastError ?? "（无内容）"}
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-5 text-zinc-700"
            />
            <p className="text-[11px] leading-4 text-zinc-500">
              平台记忆按用户隔离；这条内容已提交到运行账号记忆空间，当前通过只读桥接可查看，智能体对话可召回。
            </p>
          </div>
          <DialogFooter>
            <button type="button" onClick={() => setJobDetail(null)} className={settingsOutlineButton}>关闭</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
