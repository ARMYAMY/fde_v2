import { createBusinessId } from "@/lib/businessId";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, Check, ChevronDown, ClipboardList, FileText, Info, Loader2, Paperclip, ReceiptText, RefreshCw, Sparkles, Timer, X } from "lucide-react";
import type { BuilderClarificationAnswer, BuilderEstimateResult } from "@contracts/quoteBuilderEstimate";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { RequirementDraft } from "@/lib/quoteDraft";
import { quoteEstimateJobKey, readEstimateJobRef, writeEstimateJobRef, waitForQuoteEstimate, type EstimateJobRef } from "@/lib/quoteEstimateJob";
import { QUOTE_REQUIREMENT_PLACEHOLDER, QUOTE_REQUIREMENT_SAMPLE } from "@/lib/quoteRequirementSample";
import { useAuth } from "@/hooks/useAuth";
import { EstimateClarificationPanel } from "@/components/quote/EstimateClarificationPanel";
import { useAgentFallbackChoice } from "@/hooks/useAgentFallbackChoice";

type Material = {
  id: string;
  name: string;
  text: string;
  requiresReview: boolean;
  truncated: boolean;
  status: "reading" | "ready" | "error";
  error?: string;
  /** 识别失败时保留原文件，便于直接重试而无需重新上传。 */
  file?: File;
};

type Props = {
  priceBookId: number;
  priceBookHash?: string;
  hasItems: boolean;
  replacesEstimate?: boolean;
  initialDraft?: RequirementDraft;
  /** 草稿作用域：估算任务指针按它隔离，避免新建报价接回另一份草稿的后台任务。 */
  draftScope?: string;
  onDraftChange?: (draft: RequirementDraft) => void;
  disabled?: boolean;
  onEstimated: (result: BuilderEstimateResult) => void;
  onBusyChange?: (busy: boolean) => void;
  /** LANE-A · 卡片底部内容槽：计价基线与估算结论（与需求共用同一张白卡，不再单独占长条）。 */
  footer?: ReactNode;
};

const MAX_REQUIREMENT_LENGTH = 20_000;
const MAX_FILE_BYTES = 6 * 1024 * 1024;
const MAX_MATERIALS = 20;
const SUPPORTED_FILE = /\.(pdf|docx|pptx|xlsx|xls|png|jpe?g|webp|txt|md|csv)$/i;

function quoteAiErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/json|unexpected end|fetch|network|backend unavailable|failed to execute|non-json|load failed/i.test(message)) {
    return "连接中断了，需求材料已保留，请重新估算。";
  }
  if (/输出校验|invalid_type|invalid input|too_small|too_big/i.test(message)) {
    return "AI 这次没有生成完整估算，需求材料已保留，请重新试一次。";
  }
  return message || "暂时无法完成估算，需求材料已保留，请稍后重试。";
}

const LEGACY_CLARIFICATION_PREFIX = "请补齐影响报价的信息后重新估算：";

/** 新任务从服务端拿结构化追问；旧失败任务的消息把问题拼在冒号后，继续草稿时按同分隔符还原。 */
function clarificationQuestionsOf(error: unknown): string[] {
  const direct = (error as { questions?: unknown } | null | undefined)?.questions;
  if (Array.isArray(direct)) {
    const questions = direct.filter((question): question is string => typeof question === "string" && question.trim().length > 0).slice(0, 8);
    if (questions.length) return questions;
  }
  const message = error instanceof Error ? error.message : "";
  if (!message.startsWith(LEGACY_CLARIFICATION_PREFIX)) return [];
  return message.slice(LEGACY_CLARIFICATION_PREFIX.length).split("；").map(question => question.trim()).filter(Boolean).slice(0, 8);
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result).split(",")[1];
      if (base64) resolve(base64);
      else reject(new Error("没有读到文件内容，请重新选择文件。"));
    };
    reader.onerror = () => reject(new Error("文件读取失败，请重新选择文件。"));
    reader.onabort = () => reject(new Error("文件读取已中断，请重新选择文件。"));
    reader.readAsDataURL(file);
  });
}

function fileNameFor(file: File) {
  const fallbackExtension = file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : "png";
  return file.name && SUPPORTED_FILE.test(file.name) ? file.name : file.type.startsWith("image/") ? `聊天截图.${fallbackExtension}` : file.name;
}

/** 粘贴截图时 clipboardData.files 常为空，需要从 items.getAsFile() 取。 */
function imageFilesFromClipboard(data: DataTransfer | null): File[] {
  const fromItems = Array.from(data?.items ?? [])
    .filter(item => item.kind === "file" && item.type.startsWith("image/"))
    .map(item => item.getAsFile())
    .filter((file): file is File => file != null);
  const fromFiles = Array.from(data?.files ?? []).filter(file => file.type.startsWith("image/"));
  return fromFiles.length > 0 ? fromFiles : fromItems;
}

/** 所有已读材料 + 手写补充合并成一次完整输入；任何一份附件都不会被后续上传覆盖。 */
function requirementText(text: string, materials: Material[]): string {
  const materialText = materials
    .filter(material => material.status === "ready")
    .map(material => material.text.trim())
    .filter(Boolean)
    .join("\n\n");
  return [text.trim(), materialText].filter(Boolean).join("\n\n");
}

const readyCount = (materials: Material[]) => materials.filter(material => material.status === "ready").length;

/** 上传只读取材料（图片走视觉模型），用户补充说明后手动点一次估算，全部材料一起参与。 */
export function QuoteRequirementInput({ priceBookId, priceBookHash, hasItems, replacesEstimate = false, initialDraft, draftScope = "main", onDraftChange, disabled = false, onEstimated, onBusyChange, footer }: Props) {
  const inputId = useId();
  const { user } = useAuth();
  const jobKey = quoteEstimateJobKey(user?.id, draftScope);
  const [recoverableJob] = useState(() => initialDraft?.estimateJob ?? readEstimateJobRef(jobKey));
  const utils = trpc.useUtils();
  const chooseFallback = useAgentFallbackChoice();
  const fileInput = useRef<HTMLInputElement>(null);
  const operation = useRef(0);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const recognitionTask = useRef<string | null>(null);
  const currentBook = useRef({ id: priceBookId, hash: priceBookHash });
  const [requirement, setRequirement] = useState(initialDraft?.text || recoverableJob?.content || "");
  const [materials, setMaterials] = useState<Material[]>(initialDraft?.materials ?? []);
  const [expanded, setExpanded] = useState(!hasItems || Boolean(initialDraft?.materials.some(material => material.status === "error")));
  const [completed, setCompleted] = useState(initialDraft?.completed ?? false);
  const [estimateJob, setEstimateJob] = useState<EstimateJobRef | undefined>(recoverableJob);
  const estimateJobRef = useRef(estimateJob);
  const [phase, setPhase] = useState<"idle" | "reading" | "estimating">("idle");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  /** AI 因缺少可报价信息被拦下时，保留逐条追问；不再只展示一条拼接错误文案。 */
  const [clarification, setClarification] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [queuedCount, setQueuedCount] = useState(0);
  const queuedFiles = useRef<File[]>([]);
  const materialsRef = useRef(materials);
  const requirementRef = useRef(requirement);
  const completedRef = useRef(completed);
  const clarificationRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const busy = phase !== "idle";
  const ready = readyCount(materials);
  const hasRecognitionError = materials.some(material => material.status === "error");
  const anyTruncated = materials.some(material => material.status === "ready" && material.truncated);
  const readingStep = progress ? `${Math.min(progress.done + 1, progress.total)}/${progress.total}` : "";
  const statusTitle = busy
    ? phase === "reading" ? `正在读取材料${readingStep ? ` · ${readingStep}` : ""}` : "正在估算工作量与报价"
    : notice || `已收到 ${queuedCount} 份新材料，本轮读取结束后自动处理。`;
  const statusDetail = busy
    ? notice || (phase === "reading" ? "图片由 AI 视觉识别，读取完成后不会自动估算。" : "估算在后台进行，可以离开或刷新页面，返回后继续查看。")
    : "";

  // 手动加项后自动收起大面积需求框，把首屏让给金额与明细；再次点“提供需求”仍可展开。
  useEffect(() => {
    if (hasItems && !busy && materials.length === 0 && !completed && requirement.trim() === "") setExpanded(false);
  }, [hasItems, busy, materials.length, completed, requirement]);
  useEffect(() => {
    currentBook.current = { id: priceBookId, hash: priceBookHash };
  }, [priceBookId, priceBookHash]);
  // 明细区只在真正估算时锁定；读取材料阶段用户仍可继续编辑需求与明细。
  useEffect(() => { onBusyChange?.(phase === "estimating"); }, [phase, onBusyChange]);
  useEffect(() => { materialsRef.current = materials; }, [materials]);
  useEffect(() => { requirementRef.current = requirement; }, [requirement]);
  useEffect(() => { completedRef.current = completed; }, [completed]);
  useEffect(() => {
    if (!busy) { setElapsed(0); return; }
    const startedAt = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  useEffect(() => {
    if (clarification.length > 0) clarificationRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [clarification]);
  useEffect(() => {
    onDraftChange?.({
      text: requirement, completed, ...(estimateJob ? { estimateJob } : {}),
      materials: materials.map(({ id, name, text, requiresReview, truncated, status, error }) => ({
        id, name, text, requiresReview, truncated, status: status === "ready" ? "ready" : "error",
        ...(status === "ready" ? {} : { error: error || "这份材料尚未读取完成，请重新上传。" }),
      })),
    });
  }, [requirement, materials, completed, estimateJob, onDraftChange]);
  useEffect(() => () => { operation.current += 1; controller.current?.abort(); }, []);

  function beginOperation() {
    controller.current?.abort();
    controller.current = new AbortController();
    running.current = true;
    return ++operation.current;
  }

  function finishOperation(token: number) {
    if (token !== operation.current) return;
    running.current = false;
    setPhase("idle");
    const next = queuedFiles.current.splice(0);
    setQueuedCount(0);
    if (next.length > 0) {
      setNotice("");
      window.setTimeout(() => { if (token === operation.current) void uploadFiles(next); }, 0);
    }
  }

  function cancelOperation() {
    const wasReading = phase === "reading";
    if (wasReading && recognitionTask.current) void utils.client.quote.aiTasks.cancel.mutate({ requestId: recognitionTask.current }).catch(() => setError("取消尚未送达后台，重新打开页面可继续查看读取结果。"));
    if (!wasReading && estimateJobRef.current) {
      const cancelling = estimateJobRef.current.requestId;
      void utils.client.quote.estimateJobs.cancel.mutate({ requestId: cancelling }).then(() => {
        if (estimateJobRef.current?.requestId === cancelling) {
          estimateJobRef.current = undefined; setEstimateJob(undefined); writeEstimateJobRef(jobKey);
        }
      }).catch(() => {
        setError("取消请求尚未送达后台，任务记录已保留；可返回页面继续查看。");
      });
    }
    operation.current += 1;
    controller.current?.abort();
    running.current = false;
    const queued = queuedFiles.current.splice(0).map(file => ({
      id: `material-${createBusinessId()}`, name: fileNameFor(file), text: "", requiresReview: false,
      truncated: false, status: "error" as const, error: "本次读取已取消，可重新读取。", file,
    }));
    setMaterials(current => [
      ...current.map(material => wasReading && material.status === "reading"
        ? { ...material, status: "error" as const, error: "本次读取已取消，可重新读取。" }
        : material),
      ...queued,
    ]);
    setQueuedCount(0);
    setProgress(null);
    setPhase("idle");
    setError("");
    setNotice(wasReading ? "已取消本次读取，已读取的材料和已有明细均已保留。" : "已取消本次估算，需求材料和已有明细均已保留。");
  }

  /** 估算失败收口：AI 追问进补充面板，其他错误继续走红框。 */
  function handleEstimateFailure(cause: unknown) {
    if ((cause as { terminalJob?: boolean }).terminalJob) {
      estimateJobRef.current = undefined;
      setEstimateJob(undefined);
      writeEstimateJobRef(jobKey);
    }
    const questions = clarificationQuestionsOf(cause);
    if (questions.length) {
      setClarification(questions);
      setError("");
      setExpanded(true);
      return;
    }
    setError(quoteAiErrorMessage(cause));
  }

  async function generate(text: string, currentMaterials: Material[], token: number, resume?: EstimateJobRef, options: { provisional?: boolean; clarificationAnswers?: BuilderClarificationAnswer[] } = {}) {
    const content = resume?.content ?? requirementText(text, currentMaterials);
    if (!content.trim()) throw new Error("请先写下客户需求，或上传一份需求材料。");
    if (content.length > MAX_REQUIREMENT_LENGTH) {
      throw new Error("需求材料与补充说明合计超过 20000 字，请移除部分材料或精简后重新估算。");
    }
    const requestedBook = { id: priceBookId, hash: priceBookHash };
    setPhase("estimating");
    const job = resume ?? {
      requestId: createBusinessId(),
      content,
      priceBookId: requestedBook.id,
      ...(options.provisional ? { provisional: true } : {}),
      ...(options.clarificationAnswers?.length ? { clarificationAnswers: options.clarificationAnswers } : {}),
    };
    estimateJobRef.current = job;
    setEstimateJob(job);
    writeEstimateJobRef(jobKey, job);
    const result = await waitForQuoteEstimate(utils.client.quote.estimateJobs, job, controller.current!.signal, setNotice, Boolean(resume), chooseFallback);
    if (token !== operation.current) return;
    if (result.priceBookId !== currentBook.current.id || (currentBook.current.hash && result.priceBookHash !== currentBook.current.hash)) {
      throw Object.assign(new Error("公司价目表刚刚更新，需求已保留，请重新估算。"), { terminalJob: true });
    }
    const questions = [...result.questions];
    if (currentMaterials.some(material => material.status === "ready" && material.requiresReview)) {
      questions.push("图片中有部分文字不够清晰，请重点核对涉及数字和交付范围的估算。");
    }
    if (currentMaterials.some(material => material.status === "ready" && material.truncated)) {
      questions.push("材料较长，部分内容未完整读取，请补充后续交付范围，避免漏项。");
    }
    const latestContent = requirementText(requirementRef.current, materialsRef.current);
    setClarification([]);
    onEstimated({ ...result, questions });
    estimateJobRef.current = undefined;
    setEstimateJob(undefined);
    writeEstimateJobRef(jobKey);
    setCompleted(true);
    // 估算期间需求有变化时保持展开，让用户看到“请用最新内容重算”的提示。
    setExpanded(latestContent !== content);
    setNotice(latestContent === content
      ? ""
      : "估算期间需求有更新，当前明细基于提交时的内容；请再点「重新估算并更新明细」用最新内容重算。");
  }

  // A refresh/navigation only stops polling. Resume the SAME idempotent server job on remount.
  useEffect(() => {
    const pending = recoverableJob;
    if (!pending) return;
    const token = beginOperation();
    setExpanded(true);
    void generate(requirementRef.current, materialsRef.current, token, pending).catch(cause => {
      if (token !== operation.current) return;
      handleEstimateFailure(cause);
    }).finally(() => finishOperation(token));
    // Mount scope only; changing input must not start another estimate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 只读取材料，不自动估算：图片由多模态模型视觉转写，Word/PDF/Excel 由解析器抽取文字。
   * 单份失败不影响其他材料；用户补充说明后再点一次估算。
   */
  async function readEntries(entries: Array<{ id: string; name: string; file: File }>, base: Material[], token: number): Promise<Material[] | null> {
    let list = base;
    setPhase("reading");
    setProgress({ done: 0, total: entries.length });
    try {
      for (const [index, entry] of entries.entries()) {
        try {
          const dataBase64 = await readFile(entry.file);
          if (token !== operation.current) return null;
          const oldTask = await utils.client.quote.aiTasks.latest.query({ scope: recognitionScope(entry.id) }, { signal: controller.current?.signal });
          const task = oldTask && ["queued", "running", "succeeded"].includes(oldTask.status) ? oldTask : await utils.client.quote.aiTasks.start.mutate({ kind: "recognize", scope: recognitionScope(entry.id), requestId: createBusinessId(), input: { fileName: entry.name, dataBase64 } }, { signal: controller.current?.signal });
          const result = await readRecognitionTask(task, controller.current!.signal);
          if (token !== operation.current) return null;
          list = list.map(material => material.id === entry.id
            ? { ...material, status: "ready" as const, text: result.text, requiresReview: result.requiresReview, truncated: result.truncated, file: undefined, error: undefined }
            : material);
        } catch (cause) {
          if (token !== operation.current) return null;
          list = list.map(material => material.id === entry.id
            ? { ...material, status: "error" as const, error: quoteAiErrorMessage(cause), file: entry.file }
            : material);
        }
        setMaterials(list);
        setProgress({ done: index + 1, total: entries.length });
      }
    } finally {
      setProgress(null);
    }
    const readyMaterials = list.filter(material => material.status === "ready");
    if (readyMaterials.length === 0) {
      const failure = list.find(material => material.status === "error")?.error;
      throw new Error(failure || "材料读取失败，请重试。");
    }
    if (list.some(material => material.status === "error")) {
      // 有材料没读成功时不估算，避免用“缺一份”的材料给出看似完整的结论。
      setError("有材料读取失败，材料已全部保留；请点击「重新读取并估算」或移除失败材料后再评估。");
      return null;
    }
    setNotice(completedRef.current
      ? "材料已更新，当前报价明细未包含新材料；请点「重新估算并更新明细」用全部材料重算。"
      : `材料已读取（共 ${readyMaterials.length} 份），可继续补充说明，准备好后点「估算工作量与报价」。`);
    return list;
  }

  function recognitionScope(id: string) { return `${window.location.hash.split("?")[0]}:recognize:${id}`.slice(0, 240); }
  async function readRecognitionTask(initial: Awaited<ReturnType<typeof utils.client.quote.aiTasks.get.query>>, signal: AbortSignal) {
    let task = initial;
    let failures = 0;
    recognitionTask.current = task.requestId;
    while (!signal.aborted) {
      if (task.status === "succeeded") return task.result as { text: string; requiresReview: boolean; truncated: boolean };
      if (["failed", "cancelled"].includes(task.status)) throw new Error(task.error || "读取未完成，请重新上传");
      await new Promise<void>(resolve => setTimeout(resolve, 1500));
      signal.throwIfAborted();
      try { task = await utils.client.quote.aiTasks.get.query({ requestId: task.requestId }, { signal }); failures = 0; }
      catch (cause) {
        signal.throwIfAborted();
        const code = (cause as { data?: { code?: string } }).data?.code;
        if (++failures > 8 || (code && !["INTERNAL_SERVER_ERROR", "SERVICE_UNAVAILABLE", "TIMEOUT"].includes(code))) throw cause;
        setNotice("材料仍在后台读取，正在恢复连接；可以离开或刷新后继续查看。");
      }
    }
    throw new DOMException("Stopped viewing", "AbortError");
  }
  useEffect(() => {
    if (recoverableJob) return;
    const pending = initialDraft?.materials.filter(material => material.status === "error") ?? [];
    if (!pending.length) return;
    const token = beginOperation();
    setPhase("reading");
    void (async () => {
      for (const material of pending) {
        const task = await utils.client.quote.aiTasks.latest.query({ scope: recognitionScope(material.id) }, { signal: controller.current?.signal });
        if (!task || token !== operation.current) continue;
        try {
          const result = await readRecognitionTask(task, controller.current!.signal);
          if (token !== operation.current) return;
          setMaterials(current => current.map(entry => entry.id === material.id ? { ...entry, ...result, status: "ready", error: undefined } : entry));
        } catch (cause) {
          if (token === operation.current) setError(quoteAiErrorMessage(cause));
        }
      }
    })().catch(cause => { if (token === operation.current) setError(quoteAiErrorMessage(cause)); }).finally(() => finishOperation(token));
    // Resume the saved per-material tasks once, without needing the original binary again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function uploadFiles(files: File[]) {
    if (disabled) return;
    if (files.length === 0) return;
    const available = MAX_MATERIALS - materialsRef.current.length - queuedFiles.current.length;
    if (files.length > available) {
      setError(`最多保留 ${MAX_MATERIALS} 份材料，请先移除不需要的附件。`);
      return;
    }
    if (running.current) {
      // 读取或估算进行中追加的材料不丢弃：排队到本轮结束后自动读取，随后可重新估算。
      queuedFiles.current = [...queuedFiles.current, ...files];
      setQueuedCount(queuedFiles.current.length);
      setNotice(`已收到 ${queuedFiles.current.length} 份新材料，本轮读取结束后自动处理，无需重新上传。`);
      return;
    }
    setNotice("");
    const accepted: Array<{ id: string; name: string; file: File }> = [];
    let skipped = "";
    for (const file of files) {
      const name = fileNameFor(file);
      if (!SUPPORTED_FILE.test(name)) { skipped = "有文件类型不支持，请上传 Word、PPT、PDF、Markdown、图片、Excel 或文本文件。"; continue; }
      if (file.size > MAX_FILE_BYTES) { skipped = `「${name}」超过 6 MB，已跳过；请压缩后上传，或把需求分段粘贴。`; continue; }
      accepted.push({ id: `material-${createBusinessId()}`, name, file });
    }
    if (accepted.length === 0) { if (skipped) setError(skipped); return; }

    const token = beginOperation();
    setError(skipped);
    setExpanded(true);
    setMaterials(current => [...current, ...accepted.map(entry => ({
      id: entry.id, name: entry.name, text: "", requiresReview: false, truncated: false, status: "reading" as const, file: entry.file,
    }))]);
    const base = [
      ...materialsRef.current,
      ...accepted.map(entry => ({ id: entry.id, name: entry.name, text: "", requiresReview: false, truncated: false, status: "reading" as const, file: entry.file })),
    ];
    try {
      await readEntries(accepted, base, token);
    } catch (cause) {
      if (token === operation.current) setError(quoteAiErrorMessage(cause));
    } finally {
      finishOperation(token);
    }
  }

  // 页面任意位置粘贴截图都能加入材料（用户常直接 Ctrl+V 而不先点输入框）。
  const uploadFilesRef = useRef(uploadFiles);
  useEffect(() => { uploadFilesRef.current = uploadFiles; });
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return; // 输入框自己的 onPaste 已处理
      const images = imageFilesFromClipboard(event.clipboardData);
      if (images.length === 0) return;
      event.preventDefault();
      void uploadFilesRef.current(images);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  async function estimateText() {
    if (disabled || running.current) return;
    if (hasRecognitionError) {
      await retryFailed(true);
      return;
    }
    const provisional = clarification.length > 0;
    const token = beginOperation();
    setClarification([]);
    setError("");
    try {
      await generate(requirementRef.current, materialsRef.current, token, estimateJobRef.current, { provisional });
    } catch (cause) {
      if (token === operation.current) handleEstimateFailure(cause);
    } finally {
      finishOperation(token);
    }
  }

  async function retryFailed(estimateAfter = false) {
    if (disabled || running.current) return;
    if (materials.some(material => material.status === "error" && !material.file)) {
      setError("部分材料尚未读取完成，刷新后原文件无法恢复。请移除标记失败的附件，再重新上传；已读取的材料仍然保留。");
      return;
    }
    const failed = materials.filter(material => material.status === "error" && material.file);
    if (failed.length === 0) return;
    const token = beginOperation();
    setError("");
    const entries = failed.map(material => ({ id: material.id, name: material.name, file: material.file! }));
    const base = materials.map(material => material.status === "error" ? { ...material, status: "reading" as const, error: undefined } : material);
    setMaterials(base);
    try {
      const list = await readEntries(entries, base, token);
      if (list && estimateAfter) {
        const readyMaterials = list.filter(material => material.status === "ready");
        if (readyMaterials.length > 0) await generate(requirementRef.current, readyMaterials, token);
      }
    } catch (cause) {
      if (token === operation.current) handleEstimateFailure(cause);
    } finally {
      finishOperation(token);
    }
  }

  /** 答复只作为结构化澄清记录送给估算服务，不改需求原文；未填项由 AI 按假设披露。 */
  function submitClarification(answers: Array<{ question: string; reply: string }>, extra: string) {
    if (disabled || running.current) return;
    if (hasRecognitionError) {
      setError("有材料读取失败，请先重试读取或移除失败材料，再重新估算。");
      return;
    }
    const clarificationAnswers: BuilderClarificationAnswer[] = [
      ...answers.filter(answer => answer.reply.trim()).map(answer => ({ question: answer.question.trim(), answer: answer.reply.trim() })),
      ...(extra.trim() ? [{ question: "其他补充", answer: extra.trim() }] : []),
    ];
    setClarification([]);
    setError("");
    setExpanded(true);
    const token = beginOperation();
    void generate(requirementRef.current, materialsRef.current, token, undefined, { provisional: true, clarificationAnswers })
      .catch(cause => { if (token === operation.current) handleEstimateFailure(cause); })
      .finally(() => finishOperation(token));
  }

  function removeMaterial(id: string) {
    setMaterials(current => current.filter(material => material.id !== id));
    setError("");
  }

  function updateMaterialText(id: string, text: string) {
    setMaterials(current => current.map(material => material.id === id ? { ...material, text } : material));
  }

  const firstMaterial = materials.find(material => material.status === "ready");
  const materialTitle = ready > 0
    ? ready > 1 ? `${firstMaterial?.name ?? "客户材料"} 等 ${ready} 份材料` : firstMaterial?.name ?? "客户材料"
    : "";

  return (
    <section
      aria-label="需求材料"
      aria-busy={busy}
      className={cn("overflow-hidden rounded-xl border bg-white shadow-xs transition-colors", dragging ? "border-red-400 bg-red-50/30 ring-4 ring-red-50" : "border-zinc-200/80")}
      onDragOver={event => { if (Array.from(event.dataTransfer.types).includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={event => {
        event.preventDefault(); setDragging(false);
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 0) void uploadFiles(files);
      }}
    >
      <input
        ref={fileInput}
        type="file"
        aria-label="上传需求材料"
        className="sr-only"
        multiple
        accept=".pdf,.docx,.pptx,.md,.txt,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv"
        disabled={disabled}
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length > 0) void uploadFiles(files);
        }}
      />
      {!expanded && hasItems ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", replacesEstimate ? "bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200" : "bg-zinc-100 text-zinc-600")}>
              {replacesEstimate ? <Check className="size-3.5" /> : <FileText className="size-3.5" />}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-zinc-800">
                {replacesEstimate ? materialTitle || "客户需求已整理" : "还可以让 AI 帮你估算"}
              </p>
              {!replacesEstimate && <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">补充材料后可重新估算</p>}
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setExpanded(true)} disabled={disabled}>
            {completed ? "补充需求" : "提供需求"}<ChevronDown className="size-3.5" />
          </Button>
        </div>
      ) : (
        <div className="p-5 sm:p-6">
          <div className="mb-5 flex items-start gap-3.5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600"><Sparkles className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-zinc-500">AI · REQUIREMENT ANALYSIS</p>
              <h2 className="mt-1 text-base font-semibold tracking-tight text-zinc-900">把客户需求交给 AI</h2>
              <p className="mt-1.5 max-w-2xl text-sm leading-6 text-zinc-500">上传文档、图片或对话，AI 只提取需求、不自动估算；准备好后点一次估算，全部材料一起参与。</p>
            </div>
            {hasItems && <Button size="icon-sm" variant="ghost" aria-label="收起需求输入" disabled={busy} onClick={() => setExpanded(false)}><X className="size-4" /></Button>}
          </div>
          <div className={cn("rounded-xl border transition", busy ? "border-zinc-200 bg-zinc-50" : "border-zinc-200 bg-white focus-within:border-red-300 focus-within:ring-2 focus-within:ring-red-50")}>
            {materials.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
                {materials.map(material => (
                  <span
                    key={material.id}
                    className={cn(
                      "inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs",
                      material.status === "error" ? "border-red-200 bg-red-50 text-red-700" : "border-zinc-200 bg-zinc-50 text-zinc-700"
                    )}
                  >
                    {material.status === "reading" ? <Loader2 className="size-3.5 shrink-0 animate-spin text-zinc-500" />
                      : material.status === "error" ? <AlertTriangle className="size-3.5 shrink-0 text-red-600" />
                        : <FileText className="size-3.5 shrink-0 text-zinc-500" />}
                    <span className="max-w-[13rem] truncate">{material.name}</span>
                    {material.status === "reading" && <span className="shrink-0 text-[10px] text-zinc-500">读取中</span>}
                    {material.status === "error" && <span className="shrink-0 text-[10px] text-red-700">读取失败</span>}
                    <button type="button" aria-label={`移除需求附件 ${material.name}`} disabled={disabled || phase === "reading"} className="shrink-0 rounded text-zinc-500 hover:text-zinc-800 disabled:opacity-40" onClick={() => removeMaterial(material.id)}><X className="size-3.5" /></button>
                  </span>
                ))}
                {ready > 0 && <span className="px-1 text-[11px] text-zinc-400">共 {ready} 份材料已读取</span>}
              </div>
            )}
            <label htmlFor={inputId} className="sr-only">客户需求或补充说明</label>
            <textarea
              id={inputId}
              value={requirement}
              maxLength={MAX_REQUIREMENT_LENGTH}
              disabled={disabled}
              onChange={event => { setRequirement(event.target.value); setError(""); }}
              onPaste={event => {
                const images = imageFilesFromClipboard(event.clipboardData);
                if (images.length > 0) { event.preventDefault(); void uploadFiles(images); }
              }}
              onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void estimateText(); } }}
              placeholder={ready > 0 ? "还想补充什么？例如：还需要私有化部署，预计 6 周交付。" : QUOTE_REQUIREMENT_PLACEHOLDER}
              className="block min-h-36 w-full resize-y rounded-xl bg-transparent px-4 py-4 text-sm leading-7 text-zinc-800 outline-none placeholder:text-zinc-400 disabled:cursor-wait sm:min-h-40"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-3 py-3">
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="sm" className="text-zinc-600" disabled={disabled} onClick={() => fileInput.current?.click()}><Paperclip className="size-4" />上传文档或图片</Button>
                <Button variant="ghost" size="sm" className="text-zinc-500" disabled={disabled || requirementText(requirement, materials).trim().length > 0} title={requirementText(requirement, materials).trim().length > 0 ? "已有需求内容，清空后可使用示例" : "填入一份能直接估算的完整需求示例"} onClick={() => { setRequirement(QUOTE_REQUIREMENT_SAMPLE); setError(""); }}>填入示例</Button>
              </div>
              <Button className="h-10 rounded-lg px-4 disabled:bg-zinc-100 disabled:text-zinc-500 disabled:opacity-100" disabled={disabled || busy || (!hasRecognitionError && ready === 0 && !requirementText(requirement, materials).trim())} onClick={() => void estimateText()}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : completed ? <RefreshCw className="size-4" /> : <Sparkles className="size-4" />}
                {phase === "reading" ? "正在读取材料" : phase === "estimating" ? "正在估算工作量" : hasRecognitionError ? "重新读取并估算" : replacesEstimate ? "重新估算并更新明细" : "估算工作量与报价"}
                {!busy && <ArrowRight className="size-4" />}
              </Button>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11px] leading-5 text-zinc-500">
            <span>支持 Word、PPT、PDF、Excel、Markdown、图片 · 单份 ≤ 6 MB · 可多选、随时追加</span>
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">截图<kbd className="rounded border border-zinc-200 bg-white px-1 py-px text-[10px] leading-4 text-zinc-600">Ctrl+V</kbd>粘贴</span>
              <span aria-hidden className="text-zinc-300">·</span>
              <span className="inline-flex items-center gap-1"><kbd className="rounded border border-zinc-200 bg-white px-1 py-px text-[10px] leading-4 text-zinc-600">Ctrl/⌘ + Enter</kbd>快速估算</span>
            </span>
          </div>
          {(busy || notice || queuedCount > 0) && (
            <div role="status" aria-live="polite" className="mt-3 rounded-lg border border-zinc-200/70 bg-zinc-50 px-3.5 py-2.5">
              <div className="flex flex-wrap items-start gap-x-2.5 gap-y-2">
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                  {busy ? <Loader2 className="size-4 animate-spin text-red-500" /> : <Info className="size-4 text-zinc-400" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className={cn("text-sm leading-5", busy ? "font-medium text-zinc-800" : "text-zinc-700")}>{statusTitle}</p>
                    {busy && elapsed >= 3 && <span aria-hidden className="hidden shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] tabular-nums text-zinc-500 ring-1 ring-zinc-200/80 sm:inline-flex">已等待 {elapsed} 秒</span>}
                  </div>
                  {statusDetail && <p className="mt-1 text-xs leading-5 text-zinc-500">{statusDetail}</p>}
                </div>
                {busy && <Button variant="ghost" size="sm" className="ml-auto shrink-0 text-zinc-600" onClick={cancelOperation}>{phase === "reading" ? "取消本次读取" : "取消本次估算"}</Button>}
              </div>
            </div>
          )}
          {!hasItems && materials.length === 0 && !busy && (
            <div className="mt-4 grid gap-3 border-t border-zinc-100 pt-4 sm:grid-cols-3 sm:gap-4">
              {([
                [ClipboardList, "拆解交付任务", "拆成可验收的工作项"],
                [Timer, "估算人天", "按功能范围给出初步投入"],
                [ReceiptText, "按价目表计价", "按角色单价与税率算报价"],
              ] as const).map(([Icon, title, description]) => (
                <div key={title} className="flex items-start gap-2.5">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-zinc-50 text-zinc-500 ring-1 ring-zinc-100"><Icon className="size-3.5" /></span>
                  <div className="min-w-0"><p className="text-xs font-medium leading-5 text-zinc-800">{title}</p><p className="mt-0.5 text-[11px] leading-5 text-zinc-500">{description}</p></div>
                </div>
              ))}
            </div>
          )}
          {ready > 0 && (
            <details className="mt-3 text-xs text-zinc-500">
              <summary className="w-fit cursor-pointer py-1 hover:text-zinc-800">查看材料 · 共 {ready} 份{anyTruncated ? " · 部分内容较长，请核对范围" : ""}</summary>
              <div className="mt-2 space-y-3">
                {materials.filter(material => material.status === "ready").map((material, index) => (
                  <div key={material.id}>
                    <p className="mb-1 truncate font-medium text-zinc-600">{material.name}{material.requiresReview ? " · 部分文字不够清晰" : ""}{material.truncated ? " · 已截断" : ""}</p>
                    <textarea
                      aria-label={ready === 1 ? "需求材料原文" : `需求材料原文 ${index + 1}`}
                      className="max-h-60 min-h-32 w-full rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-6 text-zinc-600"
                      value={material.text}
                      disabled={disabled || phase === "reading"}
                      onChange={event => updateMaterialText(material.id, event.target.value)}
                    />
                  </div>
                ))}
              </div>
            </details>
          )}
          {error && <p role="alert" className="mt-3 rounded-lg border border-red-200/70 bg-red-50 px-3.5 py-2.5 text-sm leading-6 text-red-700">{error}</p>}
          {clarification.length > 0 && (
            <div ref={clarificationRef} className="mt-3 scroll-mt-20">
              <EstimateClarificationPanel
                key={clarification.join("\u0000")}
                questions={clarification}
                disabled={disabled}
                onSubmit={submitClarification}
              />
            </div>
          )}
          {replacesEstimate && <p className="mt-3 text-xs leading-5 text-zinc-500">重新估算会更新上一次 AI 明细，包括你对这些明细的修改；手动添加的服务会保留。更新后可一步撤销。</p>}
        </div>
      )}
      {/* LANE-A:card-footer —— 计价基线与估算结论并入同一张需求卡，页面不再有独立长条 */}
      {footer}
    </section>
  );
}
