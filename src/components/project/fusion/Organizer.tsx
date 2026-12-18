import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  Check,
  FileText,
  History,
  Plus,
  Trash2,
  Upload,
  Copy,
  Type,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { isBrowserProject } from "./demo/enabled";
import { SourceAiControls } from "../SourceAiControls";
import { emptyOverview } from "./OverviewData";
import { readProjectMedia, writeProjectMedia } from "./OverviewMedia";
import {
  initialOrganizer,
  manualItem,
  sampleSuggestions,
  type OrganizerSource,
  type OrganizerUpload,
  type ReviewType,
  candidateKinds,
  contentText,
} from "./OrganizerData";
import {
  readLibraryBlob,
  type LocalFile,
  type RepositoryRecord,
  type FileExtras,
} from "./LibraryData";
import "./Organizer.css";
import { MaterialPreview } from "./LibraryDocuments";
import {
  projectSourceAccept,
  requireSourceUploadKind,
  uploadProjectSource,
} from "./sourceUpload";
import type { Material } from "./LibraryData";
import { OrganizerUploadPreview } from "./OrganizerPreview";
import { OrganizerReview } from "./OrganizerReview";
import { useProjectLocal } from "./localState";

const inputTabs = ["上传资料", "选择已有资料", "粘贴文字"] as const;
const labels = ["添加资料", "核对建议", "完成"];
const surface = "space-y-4 rounded-xl border bg-white p-4 sm:p-6";

export function FusionOrganizer({
  projectId,
  canEdit,
}: {
  projectId: number;
  canEdit: boolean;
}) {
  const { user } = useAuth();
  const userId = user?.id ?? 0;
  const utils = trpc.useUtils();
  const notify = useNotify();
  const confirm = useConfirm();
  const [session, save] = useProjectLocal(
    projectId,
    "organizer",
    initialOrganizer
  );
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get("step") !== "input") return;
    if (canEdit && userId && session.step !== 1)
      save(current => ({ ...current, step: 1 }));
    const next = new URLSearchParams(params);
    next.delete("step");
    setParams(next, { replace: true });
  }, [params, setParams, canEdit, userId, session.step, save]);
  const [overview] = useProjectLocal(projectId, "overview", emptyOverview);
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const detail = trpc.project.get.useQuery(
    { projectId },
    { enabled: canEdit, retry: false }
  );
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { enabled: canEdit, retry: false }
  );
  const [fileExtras] = useProjectLocal<FileExtras>(
    projectId,
    "libraryFiles",
    {}
  );
  const [libraryFiles] = useProjectLocal<LocalFile[]>(
    projectId,
    "libraryLocalFiles",
    []
  );
  const visibleSource = (id: number | string) =>
    !fileExtras[id]?.deletedAt && !fileExtras[id]?.purged;
  const materialSources = (sources.data?.items ?? []).filter(s =>
    visibleSource(s.id)
  );
  const localMaterials = sources.data?.canReadRaw
    ? libraryFiles.filter(f => visibleSource(f.id))
    : [];
  const sample = isBrowserProject(projectId);
  const [repos] = useProjectLocal<RepositoryRecord[]>(
    projectId,
    "libraryRepos",
    []
  );
  const online =
    !sample &&
    !!(
      flags.data?.projectAiOrganizerAvailable &&
      flags.data.projectDocumentParseAvailable &&
      flags.data.projectMemoryWrite
    );
  const canManage = detail.data?.abilities.canManage ?? false;
  const [history, setHistory] = useState(false);
  const [selectedFile, setSelectedFile] = useState<Material | null>(null);
  const [previewUpload, setPreviewUpload] = useState<OrganizerUpload | null>(
    null
  );
  const [tab, setTab] = useState<(typeof inputTabs)[number]>("上传资料");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const server = trpc.projectMemory.requestProjectOrganize.useMutation();
  const createText = trpc.projectMemory.createTextSource.useMutation();
  const queue = trpc.projectMemory.aiReviewQueue.useQuery(
    { projectId, view: "pending", scope: "all", limit: 1 },
    { enabled: online && canEdit && session.step === 1, retry: false }
  );
  const processed = trpc.projectMemory.aiReviewQueue.useInfiniteQuery(
    { projectId, view: "processed", scope: "all", limit: 40 },
    {
      enabled: history && canEdit && online,
      retry: false,
      getNextPageParam: page => page.nextCursor,
    }
  );
  const activeRun = session.runId;
  const progress = trpc.projectMemory.aiRunStatus.useQuery(
    { aiRunId: activeRun ?? 1 },
    {
      enabled: online && canEdit && activeRun !== null && session.step === 1,
      retry: false,
      refetchInterval: q =>
        ["done", "waiting_review", "failed"].includes(
          q.state.data?.run.status ?? ""
        )
          ? false
          : 2500,
    }
  );
  const selected = materialSources.filter(s =>
    session.sourceIds.includes(s.id)
  );
  const uploads = session.uploads ?? [];
  const sourceCount =
    session.sourceIds.length + uploads.length + (session.text.trim() ? 1 : 0);
  const completed = overview.reviews?.find(r => r.id === session.lastId);
  const previous = queue.data?.runs.filter(r => r.pendingCount > 0) ?? [];
  const status = progress.data?.run.status;
  const isProcessing =
    activeRun !== null &&
    online &&
    session.step === 1 &&
    !!status &&
    !["failed", "done", "waiting_review"].includes(status);
  async function lockedAction(run: () => Promise<void>) {
    if (locked.current || !canEdit || !userId) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function addFiles(files: File[]) {
    if (!files.length) return;
    await lockedAction(async () => {
      if (files.length + sourceCount > 20)
        throw Error("一次最多添加 20 份资料");
      if (online) files.forEach(file => requireSourceUploadKind(file.name));
      const tagged = files.map(file => ({
        id: "organizer-" + crypto.randomUUID(),
        name: file.name,
        file,
      }));
      await writeProjectMedia(
        userId,
        projectId,
        new Map(tagged.map(({ id, file }) => [id, file])),
        []
      );
      try {
        save(s => ({
          ...s,
          uploads: [
            ...(s.uploads ?? []),
            ...tagged.map(({ id, name }) => ({ id, name })),
          ],
        }));
      } catch (e) {
        await writeProjectMedia(
          userId,
          projectId,
          new Map(),
          tagged.map(f => f.id)
        );
        throw e;
      }
    });
  }
  async function toggleLibraryFile(file: LocalFile, picked: boolean) {
    if (!sources.data?.canReadRaw) return;
    const existing = uploads.find(f => f.libraryFileId === file.id);
    if (
      !picked &&
      existing &&
      !(await confirm({
        title: "移除本次整理资料？",
        details: <p className="break-words text-base leading-6">{file.name}</p>,
        confirmLabel: "移除",
        tone: "danger",
      }))
    )
      return;
    await lockedAction(async () => {
      if (!picked && existing) {
        save(s => ({
          ...s,
          uploads: s.uploads?.filter(f => f.id !== existing.id),
        }));
        await writeProjectMedia(userId, projectId, new Map(), [existing.id]);
        return;
      }
      if (!picked || existing) return;
      if (sourceCount >= 20) throw Error("一次最多选择 20 份资料");
      if (online) requireSourceUploadKind(file.name);
      const blob = await readLibraryBlob(userId, projectId, file.id);
      if (!blob && !(sample && file.previewContent))
        throw Error("该资料文件无法读取，请重新添加。");
      const id = "organizer-" + crypto.randomUUID();
      if (blob)
        await writeProjectMedia(userId, projectId, new Map([[id, blob]]), []);
      try {
        save(s => ({
          ...s,
          uploads: [
            ...(s.uploads ?? []),
            {
              id,
              name: file.name,
              libraryFileId: file.id,
              previewContent: blob ? undefined : file.previewContent,
            },
          ],
        }));
      } catch (e) {
        await writeProjectMedia(userId, projectId, new Map(), [id]);
        throw e;
      }
    });
  }
  async function startManual() {
    await lockedAction(async () => {
      if (!sourceCount || sourceCount > 20)
        throw Error("请选择 1 至 20 份资料");
      if (session.sourceIds.some(id => !selected.some(s => s.id === id)))
        throw Error("有资料无法读取，请重新选择。");
      const material: OrganizerSource[] = selected.map(s => ({
        name: s.title,
        text: s.contentText || s.summary || "",
      }));
      if (session.text.trim())
        material.push({ name: "粘贴文字", text: session.text });
      for (const file of uploads) {
        if (file.previewContent) {
          material.push({ name: file.name, text: file.previewContent });
          continue;
        }
        const blob = await readProjectMedia(userId, projectId, file.id);
        if (!blob) throw Error(file.name + " 已无法读取，请重新选择。");
        const readable = /\.(txt|md|csv)$/i.test(file.name);
        material.push({
          name: file.name,
          text: readable ? await blob.slice(0, 16000).text() : "",
        });
      }
      const existingSource =
        localMaterials.find(f => uploads.some(u => u.libraryFileId === f.id)) ??
        localMaterials[0];
      save(s => ({
        ...s,
        mode: "manual",
        step: 2,
        batchId: crypto.randomUUID(),
        runId: null,
        manual: sample
          ? sampleSuggestions(
              material,
              detail.data?.project.ownerUserId ?? userId,
              uploads.filter(file => !file.libraryFileId),
              existingSource
                ? {
                    ...existingSource,
                    stage: fileExtras[existingSource.id]?.stage ?? "其他",
                  }
                : undefined,
              repos.find(r => !r.deletedAt && !r.purged)
            )
          : material.map(manualItem),
        names: material.map(d => d.name),
      }));
    });
  }
  async function startServer() {
    await lockedAction(async () => {
      if (!online || !sourceCount || sourceCount > 20)
        throw Error("请选择 1 至 20 份可整理的资料。");
      if (session.sourceIds.some(id => !selected.some(s => s.id === id)))
        throw Error("部分已选资料无法读取，请重新选择。");
      uploads.forEach(item => requireSourceUploadKind(item.name));
      const ids = [...session.sourceIds];
      const names = [
        ...selected.map(s => s.title),
        ...uploads.map(u => u.name),
      ];
      if (session.text.trim()) names.push("粘贴文字");
      for (const item of uploads) {
        const file = await readProjectMedia(userId, projectId, item.id);
        if (!file) throw Error("未能读取 " + item.name);
        const current = await utils.project.get.fetch(
          { projectId },
          { staleTime: 0 }
        );
        const source = await uploadProjectSource(
          file,
          item.name,
          projectId,
          current.project.version,
          createText.mutateAsync
        );
        ids.push(source.id);
        save(s => ({
          ...s,
          sourceIds: [...new Set([...s.sourceIds, source.id])],
          uploads: (s.uploads ?? []).filter(f => f.id !== item.id),
          archivedUploads: [
            ...(s.archivedUploads ?? []),
            { id: item.id, name: item.name, sourceId: source.id },
          ],
        }));
        await utils.projectMemory.listSources.invalidate({ projectId });
      }
      if (session.text.trim()) {
        const current = await utils.project.get.fetch(
          { projectId },
          { staleTime: 0 }
        );
        const item = await createText.mutateAsync({
          projectId,
          sourceType: "note",
          contentText: session.text.trim(),
          title: "整理资料 · " + session.text.trim().slice(0, 36),
          expectedProjectVersion: current.project.version,
          occurredAt: new Date(),
        });
        ids.push(item.id);
        save(s => ({
          ...s,
          sourceIds: [...new Set([...s.sourceIds, item.id])],
          text: "",
        }));
        await utils.projectMemory.listSources.invalidate({ projectId });
      }
      const current = await utils.project.get.fetch(
        { projectId },
        { staleTime: 0 }
      );
      const run = await server.mutateAsync({
        projectId,
        sourceDocumentIds: [...new Set(ids)],
        expectedMemoryRevision: current.project.memoryRevision,
      });
      save(s => ({
        ...s,
        mode: "server",
        step: 1,
        runId: run.id,
        batchId: "server-" + run.id,
        names,
        skipped: [],
        edits: {},
        notes: {},
        owners: {},
        phases: {},
      }));
      await Promise.all([
        utils.projectMemory.aiRunStatus.invalidate({ aiRunId: run.id }),
        utils.project.getOverview.invalidate({ projectId }),
        utils.projectMemory.aiReviewQueue.invalidate({ projectId }),
      ]);
    });
  }
  async function downloadFile(file: { id: string; name: string }) {
    try {
      const blob = await readProjectMedia(userId, projectId, file.id);
      if (!blob) throw Error("找不到该附件");
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = file.name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 30000);
    } catch (e) {
      notify.error("读取附件失败", e instanceof Error ? e.message : undefined);
    }
  }
  if (!canEdit) return null;
  return (
    <div className="fo-organizer">
      <header className="fo-ai-heading">
        <h2>AI整理</h2>
        <Button variant="outline" onClick={() => setHistory(true)}>
          <History />
          历史记录
        </Button>
      </header>
      <nav aria-label="AI整理步骤" className="fo-steps">
        {labels.flatMap((l, i) => [
          ...(i > 0
            ? [
                <span
                  key={l + "-line"}
                  aria-hidden="true"
                  className="fo-connector"
                />,
              ]
            : []),
          <button
            key={l}
            type="button"
            className={
              session.step === i + 1
                ? "is-current"
                : session.step > i + 1
                  ? "is-done"
                  : ""
            }
            aria-current={session.step === i + 1 ? "step" : undefined}
            disabled={
              busy ||
              (i === 1 && (!session.batchId || session.step === 3)) ||
              (i === 2 && !completed)
            }
            onClick={() => save(s => ({ ...s, step: (i + 1) as 1 | 2 | 3 }))}
          >
            <span>{i + 1}</span>
            {l}
          </button>,
        ])}
      </nav>
      {session.step === 1 && (
        <section className={surface + " fo-ai-panel"}>
          <h3 className="sr-only">添加资料</h3>
          <fieldset
            disabled={busy || isProcessing}
            className="min-w-0 space-y-4"
          >
            <div className="fo-choices" role="group" aria-label="资料来源">
              {inputTabs.map((t, index) => {
                const Icon = [Upload, Copy, Type][index];
                return (
                  <button
                    type="button"
                    key={t}
                    aria-pressed={tab === t}
                    onClick={() => setTab(t)}
                  >
                    <Icon />
                    {t}
                  </button>
                );
              })}
            </div>
            {tab === "上传资料" && (
              <div
                className="fo-ai-upload"
                onDragOver={e => e.preventDefault()}
                onDrop={e => {
                  e.preventDefault();
                  if (!busy && !isProcessing)
                    void addFiles(Array.from(e.dataTransfer.files));
                }}
              >
                <Upload size={26} />
                <Button
                  variant="outline"
                  onClick={() => input.current?.click()}
                >
                  选择资料文件
                </Button>
                <input
                  type="file"
                  ref={input}
                  accept={online ? projectSourceAccept : undefined}
                  multiple
                  hidden
                  aria-label="上传本次资料"
                  onChange={e => {
                    void addFiles(Array.from(e.target.files ?? []));
                    e.target.value = "";
                  }}
                />
              </div>
            )}
            {tab === "选择已有资料" && (
              <div className="fo-source-picker">
                {sources.isLoading && <p className="text-sm">正在读取资料…</p>}
                {sources.error && <p role="alert">{sources.error.message}</p>}
                {!sources.isLoading &&
                  !materialSources.length &&
                  !localMaterials.length && (
                    <p className="text-sm text-zinc-500">暂无项目资料</p>
                  )}
                {materialSources.map(s => (
                  <label className="fo-source-row" key={s.id}>
                    <input
                      type="checkbox"
                      className="accent-red-600"
                      checked={session.sourceIds.includes(s.id)}
                      onChange={e => {
                        if (e.target.checked && sourceCount >= 20)
                          return notify.error("一次最多选择 20 份资料");
                        const picked = e.target.checked;
                        void lockedAction(async () => {
                          const released = picked
                            ? []
                            : (session.archivedUploads ?? []).filter(
                                f => f.sourceId === s.id
                              );
                          save(prev => ({
                            ...prev,
                            sourceIds: picked
                              ? [...new Set([...prev.sourceIds, s.id])]
                              : prev.sourceIds.filter(n => n !== s.id),
                            archivedUploads: picked
                              ? prev.archivedUploads
                              : prev.archivedUploads?.filter(
                                  f => f.sourceId !== s.id
                                ),
                          }));
                          await writeProjectMedia(
                            userId,
                            projectId,
                            new Map(),
                            released.map(f => f.id)
                          );
                        });
                      }}
                    />
                    <FileText size={17} />
                    <span>
                      {s.title}
                      <small>{fileExtras[s.id]?.stage || "其他"}</small>
                    </span>
                  </label>
                ))}
                {localMaterials.map(f => (
                  <label className="fo-source-row" key={f.id}>
                    <input
                      type="checkbox"
                      className="accent-red-600"
                      checked={uploads.some(u => u.libraryFileId === f.id)}
                      onChange={e =>
                        void toggleLibraryFile(f, e.target.checked)
                      }
                    />
                    <FileText size={17} />
                    <span>
                      {f.name}
                      <small>{fileExtras[f.id]?.stage || "其他"}</small>
                    </span>
                  </label>
                ))}
              </div>
            )}
            {tab === "粘贴文字" && (
              <textarea
                aria-label="粘贴文字"
                placeholder="粘贴会议纪要、需求变更或开发记录"
                className="min-h-36 w-full rounded-lg border p-3 text-sm"
                maxLength={200000}
                value={session.text}
                onChange={e =>
                  save(prev => ({ ...prev, text: e.target.value }))
                }
              />
            )}
            {(selected.length > 0 || uploads.length > 0) && (
              <div className="fo-picked-files" aria-label="本次资料">
                {selected.map(s => (
                  <div className="fo-picked" key={"source-" + s.id}>
                    <FileText size={18} />
                    <span>{s.title}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setSelectedFile({
                          id: String(s.id),
                          name: s.originalFileName || s.title,
                          stage: fileExtras[s.id]?.stage || "其他",
                          createdAt: String(s.createdAt ?? s.occurredAt),
                          uploader: "",
                          size: s.fileSize,
                          source: s,
                        })
                      }
                    >
                      预览
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={"移除" + s.title}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: "移除这份整理资料？",
                            details: s.title,
                            confirmLabel: "移除资料",
                            tone: "danger",
                          })
                        )
                          void lockedAction(async () => {
                            const released = (
                              session.archivedUploads ?? []
                            ).filter(f => f.sourceId === s.id);
                            save(prev => ({
                              ...prev,
                              sourceIds: prev.sourceIds.filter(
                                id => id !== s.id
                              ),
                              archivedUploads: prev.archivedUploads?.filter(
                                f => f.sourceId !== s.id
                              ),
                            }));
                            await writeProjectMedia(
                              userId,
                              projectId,
                              new Map(),
                              released.map(f => f.id)
                            );
                          });
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                {uploads.map(file => (
                  <div className="fo-picked" key={file.id}>
                    <FileText size={18} />
                    <span>{file.name}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setPreviewUpload(file)}
                    >
                      预览
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={"移除" + file.name}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: "移除这份整理资料？",
                            details: file.name,
                            confirmLabel: "移除资料",
                            tone: "danger",
                          })
                        )
                          void lockedAction(async () => {
                            save(s => ({
                              ...s,
                              uploads: s.uploads?.filter(f => f.id !== file.id),
                            }));
                            await writeProjectMedia(
                              userId,
                              projectId,
                              new Map(),
                              [file.id]
                            );
                          });
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </fieldset>
          {activeRun !== null &&
            (progress.isLoading || progress.error || status) && (
              <div
                className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm"
                role="status"
              >
                {progress.isLoading
                  ? "正在读取批次…"
                  : progress.error?.message ||
                    {
                      failed: progress.data?.run.errorMessage || "整理失败",
                      done: "整理完成",
                      waiting_review: "资料解析需要人工确认",
                    }[status as "failed" | "done" | "waiting_review"] ||
                    "正在整理资料… " + (progress.data?.progress ?? 0) + "%"}
                {status === "done" && (
                  <Button
                    className="ml-2"
                    size="sm"
                    onClick={() =>
                      save(s => ({
                        ...s,
                        step: (progress.data?.pendingCount ?? 0) > 0 ? 2 : 3,
                        mode: "server",
                      }))
                    }
                  >
                    {progress.data?.pendingCount ? "核对建议" : "查看完成结果"}
                  </Button>
                )}
                {status === "waiting_review" &&
                  progress.data?.run.sourceScopeJson.map(id => (
                    <SourceAiControls
                      key={id}
                      projectId={projectId}
                      sourceDocumentId={id}
                      canView={canEdit}
                      canManage={canManage}
                      parseEnabled
                      aiEnabled={false}
                    />
                  ))}
              </div>
            )}
          {!activeRun && previous.length > 0 && (
            <div className="space-y-2">
              {previous.map(run => (
                <button
                  key={run.id}
                  className="block text-sm text-red-700 underline"
                  onClick={() =>
                    save(s => ({
                      ...s,
                      step: 2,
                      runId: run.id,
                      batchId: "server-" + run.id,
                      mode: "server",
                      names: run.sources.map(x => x.title),
                      skipped: [],
                      edits: {},
                      notes: {},
                      phases: {},
                      owners: {},
                    }))
                  }
                >
                  继续核对{" "}
                  {new Date(run.createdAt ?? 0).toLocaleString("zh-CN")} 的{" "}
                  {run.pendingCount} 条建议
                </button>
              ))}
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          {flags.error && (
            <p role="alert" className="text-sm text-red-700">
              {flags.error.message}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {online && (
              <Button
                variant="outline"
                disabled={busy || !sourceCount || isProcessing}
                onClick={() => void startManual()}
              >
                <FileText />
                本地人工整理
              </Button>
            )}
            <Button
              disabled={busy || !sourceCount || isProcessing || flags.isLoading}
              onClick={() => void (online ? startServer() : startManual())}
            >
              <Sparkles />
              {busy ? "处理中…" : "开始整理"}
            </Button>
          </div>
        </section>
      )}
      {session.step === 2 && (
        <OrganizerReview {...{ projectId, canEdit, canManage }} />
      )}
      {session.step === 3 && (
        <section className={surface + " text-center"}>
          <Check className="mx-auto size-8 rounded-full bg-emerald-50 p-1 text-emerald-700" />
          <h3 className="font-semibold">整理完成</h3>
          <p className="text-sm text-zinc-500">
            {completed
              ? "已采用 " +
                completed.items.filter(i => i.accepted).length +
                " 项 · 未采用 " +
                completed.items.filter(i => !i.accepted).length +
                " 项"
              : "本批次没有待采用建议"}
          </p>
          <div className="flex justify-center gap-2">
            <Button variant="outline" onClick={() => setHistory(true)}>
              查看历史
            </Button>
            <Button onClick={() => save(initialOrganizer)}>
              <Plus />
              新一轮整理
            </Button>
          </div>
        </section>
      )}
      {selectedFile && (
        <MaterialPreview
          item={selectedFile}
          userId={userId}
          projectId={projectId}
          allowRaw={sources.data?.canReadRaw === true}
          onClose={() => setSelectedFile(null)}
        />
      )}
      {previewUpload && (
        <OrganizerUploadPreview
          file={previewUpload}
          userId={userId}
          projectId={projectId}
          onClose={() => setPreviewUpload(null)}
        />
      )}
      <Dialog open={history} onOpenChange={setHistory}>
        <DialogContent aria-describedby={undefined} className="fo-ai-dialog">
          <DialogHeader>
            <DialogTitle>整理历史</DialogTitle>
          </DialogHeader>
          {(overview.reviews ?? []).map(record => (
            <details key={record.id} className="rounded-lg border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                {new Date(record.time).toLocaleString("zh-CN")} ·{" "}
                {record.mode === "manual"
                  ? sample
                    ? "本地演示整理"
                    : "本地人工整理"
                  : "AI整理"}{" "}
                · {record.items.length}项
              </summary>
              <div className="mt-3 space-y-2">
                <p className="break-words text-xs text-zinc-500">
                  {record.sources.join("、")}
                </p>
                {record.uploads?.map(file => (
                  <button
                    className="mr-2 text-sm underline"
                    key={file.id}
                    onClick={() =>
                      file.previewContent
                        ? setPreviewUpload(file)
                        : void downloadFile(file)
                    }
                  >
                    {file.name}
                  </button>
                ))}
                {record.items.map((item, i) => (
                  <article className="rounded border p-3 text-sm" key={i}>
                    <span className="text-xs text-zinc-500">
                      {item.label} · {item.accepted ? "已采用" : "未采用"}
                      {processed.data?.pages.flatMap(page => page.items).filter(candidate =>
                        candidate.id === item.candidateId && candidate.acceptedTargetDeleted).map(candidate =>
                          <span key={candidate.id}>{candidate.candidateType === "risk" ? " · 关联风险已删除" : " · 关联任务已删除"}</span>)}
                    </span>
                    <p className="mt-1 whitespace-pre-wrap">{item.content}</p>
                    {item.fields?.length ? (
                      <dl className="fo-card-fields">
                        {item.fields.map(([label, value]) => (
                          <div key={label}>
                            <dt>{label}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    {item.note && <p>说明：{item.note}</p>}
                    {item.sourceName && (
                      <details>
                        <summary className="cursor-pointer text-xs text-zinc-500">
                          来源资料
                        </summary>
                        <p>{item.sourceName}</p>
                        <p className="whitespace-pre-wrap">{item.excerpt}</p>
                      </details>
                    )}
                  </article>
                ))}
              </div>
            </details>
          ))}
          {history &&
            online &&
            processed.data?.pages
              .flatMap(p => p.items)
              .filter(
                i =>
                  i.acceptedTargetDeleted || !overview.reviews?.some(h =>
                    h.id === "server-" + i.aiRunId &&
                    h.items.some(item => item.candidateId === i.id ||
                      (item.candidateId === undefined && item.accepted &&
                        i.status === "accepted" &&
                        item.content === contentText(i.candidateType as ReviewType, i.payloadJson)))
                  )
              )
              .map(item => (
                <article className="rounded border p-3 text-sm" key={item.id}>
                  <p className="text-xs text-zinc-500">
                    {candidateKinds[item.candidateType as ReviewType][1]} ·{" "}
                    {item.status === "accepted" ? "已采用" : "未采用"} ·{" "}
                    {item.sourceTitle}
                    {item.acceptedTargetDeleted && (item.candidateType === "risk" ? " · 关联风险已删除" : " · 关联任务已删除")}
                  </p>
                  {contentText(
                    item.candidateType as ReviewType,
                    item.payloadJson
                  )}
                </article>
              ))}
          {online && processed.error && (
            <p role="alert">{processed.error.message}</p>
          )}
          {online && processed.hasNextPage && (
            <Button
              variant="outline"
              disabled={processed.isFetchingNextPage}
              onClick={() => void processed.fetchNextPage()}
            >
              更多记录
            </Button>
          )}
          {!overview.reviews?.length && !processed.data?.pages[0]?.total && (
            <p className="text-sm text-zinc-500">
              {online && processed.isLoading ? "正在读取历史…" : "暂无整理历史"}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
