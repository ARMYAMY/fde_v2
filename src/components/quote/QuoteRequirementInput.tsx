import { createBusinessId } from "@/lib/businessId";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, Check, ChevronDown, ClipboardList, FileText, Loader2, Paperclip, ReceiptText, RefreshCw, Sparkles, Timer, X } from "lucide-react";
import type { BuilderEstimateResult } from "@contracts/quoteBuilderEstimate";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { RequirementDraft } from "@/lib/quoteDraft";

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
  priceBookVersion?: number;
  priceBookHash?: string;
  hasItems: boolean;
  replacesEstimate?: boolean;
  initialDraft?: RequirementDraft;
  onDraftChange?: (draft: RequirementDraft) => void;
  disabled?: boolean;
  onEstimated: (result: BuilderEstimateResult) => void;
  onBusyChange?: (busy: boolean) => void;
  /** LANE-A · 卡片底部内容槽：计价基线与估算结论（与需求共用同一张白卡，不再单独占长条）。 */
  footer?: ReactNode;
};

const MAX_REQUIREMENT_LENGTH = 8000;
const MAX_FILE_BYTES = 6 * 1024 * 1024;
const MAX_MATERIALS = 20;
const SUPPORTED_FILE = /\.(pdf|docx|xlsx|xls|png|jpe?g|webp|txt|md|csv)$/i;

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

/** 上传后连续读取与估算；材料会累积，新增一份会用全部材料重新完整估算。 */
export function QuoteRequirementInput({ priceBookId, priceBookVersion, priceBookHash, hasItems, replacesEstimate = false, initialDraft, onDraftChange, disabled = false, onEstimated, onBusyChange, footer }: Props) {
  const inputId = useId();
  const utils = trpc.useUtils();
  const fileInput = useRef<HTMLInputElement>(null);
  const operation = useRef(0);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const currentBook = useRef({ id: priceBookId, hash: priceBookHash });
  const [requirement, setRequirement] = useState(initialDraft?.text ?? "");
  const [materials, setMaterials] = useState<Material[]>(initialDraft?.materials ?? []);
  const [expanded, setExpanded] = useState(!hasItems || Boolean(initialDraft?.materials.some(material => material.status === "error")));
  const [completed, setCompleted] = useState(initialDraft?.completed ?? false);
  const [phase, setPhase] = useState<"idle" | "reading" | "estimating">("idle");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [queuedCount, setQueuedCount] = useState(0);
  const queuedFiles = useRef<File[]>([]);
  const materialsRef = useRef(materials);
  const requirementRef = useRef(requirement);
  const [dragging, setDragging] = useState(false);
  const busy = phase !== "idle";
  const ready = readyCount(materials);
  const hasRecognitionError = materials.some(material => material.status === "error");
  const anyTruncated = materials.some(material => material.status === "ready" && material.truncated);

  // 手动加项后自动收起大面积需求框，把首屏让给金额与明细；再次点“提供需求”仍可展开。
  useEffect(() => {
    if (hasItems && !busy && materials.length === 0 && !completed && requirement.trim() === "") setExpanded(false);
  }, [hasItems, busy, materials.length, completed, requirement]);
  useEffect(() => {
    currentBook.current = { id: priceBookId, hash: priceBookHash };
  }, [priceBookId, priceBookHash]);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => { materialsRef.current = materials; }, [materials]);
  useEffect(() => { requirementRef.current = requirement; }, [requirement]);
  useEffect(() => {
    onDraftChange?.({
      text: requirement, completed,
      materials: materials.map(({ id, name, text, requiresReview, truncated, status, error }) => ({
        id, name, text, requiresReview, truncated, status: status === "ready" ? "ready" : "error",
        ...(status === "ready" ? {} : { error: error || "这份材料尚未读取完成，请重新上传。" }),
      })),
    });
  }, [requirement, materials, completed, onDraftChange]);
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
    operation.current += 1;
    controller.current?.abort();
    running.current = false;
    const queued = queuedFiles.current.splice(0).map(file => ({
      id: `material-${createBusinessId()}`, name: fileNameFor(file), text: "", requiresReview: false,
      truncated: false, status: "error" as const, error: "本次读取已取消，可重新读取。", file,
    }));
    setMaterials(current => [...current.map(material => material.status === "reading" ? { ...material, status: "error" as const, error: "本次读取已取消，可重新读取。" } : material), ...queued]);
    setQueuedCount(0);
    setPhase("idle");
    setError("");
    setNotice("已取消本次估算，需求材料和已有明细均已保留。");
  }

  async function generate(text: string, currentMaterials: Material[], token: number) {
    const content = requirementText(text, currentMaterials);
    if (!content.trim()) throw new Error("请先写下客户需求，或上传一份需求材料。");
    if (content.length > MAX_REQUIREMENT_LENGTH) {
      throw new Error("需求材料与补充说明合计超过 8000 字，请移除部分材料或精简后重新估算。");
    }
    const requestedBook = { id: priceBookId, hash: priceBookHash };
    setPhase("estimating");
    const result = await utils.client.quote.estimateBuilderWithAi.mutate({ requirement: content, priceBookId: requestedBook.id }, { signal: controller.current?.signal });
    if (token !== operation.current) return;
    if (result.priceBookId !== currentBook.current.id || (currentBook.current.hash && result.priceBookHash !== currentBook.current.hash)) {
      throw new Error("公司价目表刚刚更新，需求已保留，请重新估算。");
    }
    const questions = [...result.questions];
    if (currentMaterials.some(material => material.status === "ready" && material.requiresReview)) {
      questions.push("图片中有部分文字不够清晰，请重点核对涉及数字和交付范围的估算。");
    }
    if (currentMaterials.some(material => material.status === "ready" && material.truncated)) {
      questions.push("材料较长，部分内容未完整读取，请补充后续交付范围，避免漏项。");
    }
    onEstimated({ ...result, questions });
    setCompleted(true);
    setExpanded(false);
    setNotice("");
  }

  /** 逐份识别后，用全部可读材料一次性估算；单份失败不影响其他材料。 */
  async function recognizeAndEstimate(entries: Array<{ id: string; name: string; file: File }>, base: Material[], token: number) {
    let list = base;
    setPhase("reading");
    for (const entry of entries) {
      try {
        const dataBase64 = await readFile(entry.file);
        if (token !== operation.current) return;
        const result = await utils.client.quote.recognizeRequirement.mutate({ fileName: entry.name, dataBase64 }, { signal: controller.current?.signal });
        if (token !== operation.current) return;
        list = list.map(material => material.id === entry.id
          ? { ...material, status: "ready" as const, text: result.text, requiresReview: result.requiresReview, truncated: result.truncated, file: undefined, error: undefined }
          : material);
      } catch (cause) {
        if (token !== operation.current) return;
        list = list.map(material => material.id === entry.id
          ? { ...material, status: "error" as const, error: quoteAiErrorMessage(cause), file: entry.file }
          : material);
      }
      setMaterials(list);
    }
    const readyMaterials = list.filter(material => material.status === "ready");
    if (readyMaterials.length === 0) {
      const failure = list.find(material => material.status === "error")?.error;
      throw new Error(failure || "材料读取失败，请重试。");
    }
    if (list.some(material => material.status === "error")) {
      // 有材料没读成功时不估算，避免用“缺一份”的材料给出看似完整的结论。
      setError("有材料读取失败，材料已全部保留；请点击「重新读取并估算」或移除失败材料后再评估。");
      return;
    }
    await generate(requirementRef.current, readyMaterials, token);
  }

  async function uploadFiles(files: File[]) {
    if (disabled) return;
    if (files.length === 0) return;
    const available = MAX_MATERIALS - materialsRef.current.length - queuedFiles.current.length;
    if (files.length > available) {
      setError(`最多保留 ${MAX_MATERIALS} 份材料，请先移除不需要的附件。`);
      return;
    }
    if (running.current) {
      // 估算/识别进行中追加的材料不丢弃：排队到本轮结束后自动并入，再完整评估一次。
      queuedFiles.current = [...queuedFiles.current, ...files];
      setQueuedCount(queuedFiles.current.length);
      setNotice(`已收到 ${queuedFiles.current.length} 份新材料，本轮完成后会自动加入，并用全部材料重新评估。`);
      return;
    }
    setNotice("");
    const accepted: Array<{ id: string; name: string; file: File }> = [];
    let skipped = "";
    for (const file of files) {
      const name = fileNameFor(file);
      if (!SUPPORTED_FILE.test(name)) { skipped = "有文件类型不支持，请上传 Word、PDF、Markdown、图片、Excel 或文本文件。"; continue; }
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
      await recognizeAndEstimate(accepted, base, token);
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

  async function estimateText() {    if (disabled || running.current) return;
    if (hasRecognitionError) {
      await retryFailed();
      return;
    }
    const token = beginOperation();
    setError("");
    try {
      await generate(requirementRef.current, materialsRef.current, token);
    } catch (cause) {
      if (token === operation.current) setError(quoteAiErrorMessage(cause));
    } finally {
      finishOperation(token);
    }
  }

  async function retryFailed() {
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
      await recognizeAndEstimate(entries, base, token);
    } catch (cause) {
      if (token === operation.current) setError(quoteAiErrorMessage(cause));
    } finally {
      finishOperation(token);
    }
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
        accept=".pdf,.docx,.md,.txt,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv"
        disabled={disabled || busy}
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length > 0) void uploadFiles(files);
        }}
      />
      {!expanded && hasItems ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", replacesEstimate ? "bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200" : "bg-zinc-100 text-zinc-600")}>
              {replacesEstimate ? <Check className="size-4" /> : <FileText className="size-4" />}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-zinc-800">
                {replacesEstimate ? materialTitle || "客户需求已整理" : "还可以让 AI 帮你估算"}
              </p>
              <p className="mt-0.5 text-xs text-zinc-500">
                {replacesEstimate ? `估算已放入下方明细；已保留 ${ready} 份材料，可随时继续补充。` : "上传文档或粘贴对话，自动拆出工作量；多份材料会一起评估。"}
              </p>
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
              <p className="mt-1.5 max-w-2xl text-sm leading-6 text-zinc-500">上传文档、图片或粘贴对话。材料会累积，每次估算都会完整读取全部材料，随时可以继续补充。</p>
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
                    <button type="button" aria-label={`移除需求附件 ${material.name}`} disabled={disabled || busy} className="shrink-0 rounded text-zinc-500 hover:text-zinc-800 disabled:opacity-40" onClick={() => removeMaterial(material.id)}><X className="size-3.5" /></button>
                  </span>
                ))}
                {ready > 0 && <span className="px-1 text-[11px] text-zinc-400">共 {ready} 份材料参与本次评估</span>}
              </div>
            )}
            <label htmlFor={inputId} className="sr-only">客户需求或补充说明</label>
            <textarea
              id={inputId}
              value={requirement}
              maxLength={MAX_REQUIREMENT_LENGTH}
              disabled={disabled || busy}
              onChange={event => { setRequirement(event.target.value); setError(""); }}
              onPaste={event => {
                const images = imageFilesFromClipboard(event.clipboardData);
                if (images.length > 0) { event.preventDefault(); void uploadFiles(images); }
              }}
              onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void estimateText(); } }}
              placeholder={ready > 0 ? "还想补充什么？例如：还需要私有化部署，预计 6 周交付。" : "例如：客户想做一个内部知识库问答系统，需要接入企业微信、导入现有文档，部署在客户服务器上，并给业务团队做一次培训。"}
              className="block min-h-36 w-full resize-y rounded-xl bg-transparent px-4 py-4 text-sm leading-7 text-zinc-800 outline-none placeholder:text-zinc-400 disabled:cursor-wait sm:min-h-40"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-3 py-3">
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="sm" className="text-zinc-600" disabled={disabled || busy} onClick={() => fileInput.current?.click()}><Paperclip className="size-4" />上传文档或图片</Button>
                <Button variant="ghost" size="sm" className="text-zinc-500" disabled={disabled || busy || requirementText(requirement, materials).trim().length > 0} title={requirementText(requirement, materials).trim().length > 0 ? "已有需求内容，清空后可使用示例" : undefined} onClick={() => { setRequirement("客户需要一个内部知识库问答系统，导入现有 Word/PDF 文档，支持引用来源和权限控制，接入企业微信，部署在客户服务器上，并给业务团队做一次操作培训。"); setError(""); }}>填入示例</Button>
              </div>
              <Button className="h-10 rounded-lg px-4 disabled:bg-zinc-100 disabled:text-zinc-500 disabled:opacity-100" disabled={disabled || busy || (!hasRecognitionError && ready === 0 && !requirementText(requirement, materials).trim())} onClick={() => void estimateText()}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : completed ? <RefreshCw className="size-4" /> : <Sparkles className="size-4" />}
                {phase === "reading" ? "正在读取材料" : phase === "estimating" ? "正在估算工作量" : hasRecognitionError ? "重新读取并估算" : replacesEstimate ? "重新估算并更新明细" : "估算工作量与报价"}
                {!busy && <ArrowRight className="size-4" />}
              </Button>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs leading-5 text-zinc-500">
            <span>Word / PDF / Markdown / 图片，单个不超过 6 MB；可一次多选，随时追加 · Ctrl+V 粘贴截图<span className="hidden sm:inline"> · Ctrl/⌘ + Enter 快速估算</span></span>
            {priceBookVersion != null && <span>公司价目表 v{priceBookVersion}</span>}
          </div>
          {!hasItems && (
            <div className="mt-5 grid gap-4 border-t border-zinc-100 pt-5 sm:grid-cols-3">
              {([
                [ClipboardList, "拆解交付任务", "把文档或对话拆成可验收的工作项"],
                [Timer, "估算人天", "按功能范围给出初步投入，随时可改"],
                [ReceiptText, "按价目表计价", "按角色单价与税率算出报价"],
              ] as const).map(([Icon, title, description]) => (
                <div key={title} className="flex items-start gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-zinc-50 text-zinc-500"><Icon className="size-4" /></span>
                  <div className="min-w-0"><p className="text-xs font-medium text-zinc-800">{title}</p><p className="mt-0.5 text-xs leading-5 text-zinc-500">{description}</p></div>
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
                      disabled={disabled || busy}
                      onChange={event => updateMaterialText(material.id, event.target.value)}
                    />
                  </div>
                ))}
              </div>
            </details>
          )}
          {(notice || queuedCount > 0) && (
            <p role="status" className="mt-4 rounded-lg bg-zinc-50 px-3 py-2.5 text-sm leading-6 text-zinc-700">
              {notice || `已收到 ${queuedCount} 份新材料，本轮完成后会自动加入，并用全部材料重新评估。`}
            </p>
          )}
          {busy && (
            <div role="status" aria-live="polite" className="mt-4 flex flex-wrap items-center gap-2.5 text-sm text-zinc-600">
              <Loader2 className="size-4 animate-spin text-red-500" />
              <span className="flex-1">{phase === "reading" ? "正在读取材料，完成后会用全部材料一起估算，无需额外操作。" : "正在完整拆分交付任务、估算投入，并匹配公司单价…"}</span>
              <Button variant="ghost" size="sm" onClick={cancelOperation}>取消本次估算</Button>
            </div>
          )}
          {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2.5 text-sm leading-6 text-red-700">{error}</p>}
          {replacesEstimate && <p className="mt-3 text-xs leading-5 text-zinc-500">重新估算会更新上一次 AI 明细，包括你对这些明细的修改；手动添加的服务会保留。更新后可一步撤销。</p>}
        </div>
      )}
      {/* LANE-A:card-footer —— 计价基线与估算结论并入同一张需求卡，页面不再有独立长条 */}
      {footer}
    </section>
  );
}
