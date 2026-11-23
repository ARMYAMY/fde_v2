import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { QuoteAiTaskStatus } from "@/components/quote/QuoteAiTaskStatus";
import { useNavigate, useParams } from "react-router";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Download,
  FileSignature,
  FileSearch,
  Loader2,
  MessageSquare,
  Pencil,
  RotateCcw,
  Save,
  Scale,
  Send,
  Sparkles,
} from "lucide-react";
import type { ContractContent, ContractStatus } from "@contracts/quoteContract";
import type { ContractAiReviewResult, ContractClauseKey, ContractReviewAnnotation, ContractReviewFocus } from "@contracts/quoteContractReview";
import { CONTRACT_CLAUSE_META, appendSuggestion, mergeReviewAnnotations, replaceQuote, sortReviewAnnotations } from "@contracts/quoteContractReview";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { Textarea } from "@/components/ui/textarea";
import { ContractHeaderArt } from "@/components/contract/ContractArtwork";
import { annotationAnchor, AnnotationCard, AnnotatedClauseBody, ClauseAnnotationRail, type AppliedAnnotation } from "@/components/contract/ContractReviewAnnotations";
import { authorTone } from "@/components/contract/annotationAuthorTone";
import { useNotify } from "@/components/common/AppNotifications";
import { getToken, useAuth } from "@/hooks/useAuth";
import { formatDateTime } from "@/lib/quote";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";

const STATUS_CLASS: Record<string, string> = {
  draft: "bg-zinc-100 text-zinc-600 ring-zinc-200",
  finalized: "bg-zinc-50 text-zinc-700 ring-zinc-200",
  signed: "bg-zinc-100 text-zinc-800 ring-zinc-200",
  void: "bg-red-50 text-red-600 ring-red-200",
};

const STATUS_DOT: Record<string, string> = {
  draft: "bg-zinc-400",
  finalized: "bg-zinc-500",
  signed: "bg-zinc-700",
  void: "bg-red-500",
};

const CLAUSE_FIELDS: Array<{ key: keyof ContractContent["clauses"]; label: string; index: string }> = [
  { key: "purchaseService", label: "采购及服务内容", index: "一" },
  { key: "payment", label: "价款及支付", index: "三" },
  { key: "acceptance", label: "服务验收与异议", index: "四" },
  { key: "intellectualProperty", label: "所有权和知识产权", index: "五" },
  { key: "confidentialityCompliance", label: "保密及合规要求", index: "六" },
  { key: "liability", label: "违约责任", index: "七" },
  { key: "forceMajeure", label: "免责条款", index: "八" },
  { key: "disputeResolution", label: "争议解决方式", index: "九" },
  { key: "effectiveness", label: "合同的生效和变更", index: "十" },
  { key: "otherTerms", label: "其他约定", index: "十一" },
];

const STATUS_STEPS: Array<{ key: ContractStatus; label: string }> = [
  { key: "draft", label: "草稿" },
  { key: "finalized", label: "已定稿" },
  { key: "signed", label: "已签署" },
];

const REVIEW_TONE = {
  red: { dot: "bg-red-500" },
  zinc: { dot: "bg-zinc-400" },
} as const;

/** 把「关键词：说明」拆成两段，避免审查报告像模型原文直出。 */
function splitReviewItem(text: string): { keyword: string | null; detail: string } {
  const withoutListMark = text.replace(/^(\d+[.、)）]\s+|[-•]\s+|（\d+）\s*)/, "").trim();
  const match = withoutListMark.match(/^([^：:]{2,14})[：:]\s*/);
  if (!match) return { keyword: null, detail: withoutListMark };
  return { keyword: match[1].trim(), detail: withoutListMark.slice(match[0].length).trim() };
}

function ReviewList({ title, items, tone }: { title: string; items: string[]; tone: keyof typeof REVIEW_TONE }) {
  if (items.length === 0) return null;
  const palette = REVIEW_TONE[tone];
  return (
    <section>
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-900">
          <span aria-hidden className={cn("size-1.5 rounded-full", palette.dot)} />
          {title}
        </h3>
        <span className="tabular-nums text-[11px] text-zinc-400">{items.length} 条</span>
      </div>
      <ol className="mt-2 divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
        {items.map((item, index) => {
          const { keyword, detail } = splitReviewItem(item);
          return (
            <li key={`${index}-${item.slice(0, 12)}`} className="flex gap-2.5 px-3.5 py-2.5">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-zinc-50 text-[10px] font-medium tabular-nums text-zinc-500 ring-1 ring-zinc-200">
                {index + 1}
              </span>
              <p className="min-w-0 text-[12.5px] leading-5 text-zinc-600">
                {keyword && <><span className="font-medium text-zinc-900">{keyword}</span><span className="mx-1 text-zinc-300">·</span></>}
                {detail}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** 条款目录：与正文 11 章 + 签署 + 两个附件一一对应。 */
const TOC_ITEMS: Array<{ index: string; label: string; key?: ContractClauseKey }> = [
  { index: "一", label: "采购内容", key: "purchaseService" },
  { index: "二", label: "期限联系人", key: "serviceTerm" },
  { index: "三", label: "价款支付", key: "payment" },
  { index: "四", label: "验收", key: "acceptance" },
  { index: "五", label: "知识产权", key: "intellectualProperty" },
  { index: "六", label: "保密合规", key: "confidentialityCompliance" },
  { index: "七", label: "违约", key: "liability" },
  { index: "八", label: "免责", key: "forceMajeure" },
  { index: "九", label: "争议", key: "disputeResolution" },
  { index: "十", label: "生效变更", key: "effectiveness" },
  { index: "十一", label: "其他约定", key: "otherTerms" },
  { index: "签署", label: "签署栏" },
  { index: "附件一", label: "采购订单" },
  { index: "附件二", label: "验收报告" },
];

/** 乙方抬头与收款账户（管理员可改，写入 quote_settings:company.profile 合并视图）。 */
type CompanyDraft = {
  name: string;
  address: string;
  taxNo: string;
  bankName: string;
  bankAccount: string;
  bankCode: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
};

/** 页头动作按钮：与报价详情页头同一套尺寸（h-8 / text-xs / rounded-lg），保持两模块默认样式一致。 */
const PRIMARY_ACTION_CLASS = "inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#d00018] px-3.5 text-xs font-semibold leading-4 text-white shadow-[0_1px_2px_rgba(208,0,24,0.24),inset_0_1px_0_rgba(255,255,255,0.14)] outline-none transition-all duration-150 hover:bg-[#b00014] hover:shadow-[0_2px_6px_rgba(208,0,24,0.28),inset_0_1px_0_rgba(255,255,255,0.14)] focus-visible:ring-2 focus-visible:ring-red-500/35 focus-visible:ring-offset-1 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_ACTION_CLASS = "inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-3.5 text-xs font-medium leading-4 text-zinc-700 shadow-[0_1px_2px_rgba(24,24,27,0.04)] outline-none transition-all duration-150 hover:border-zinc-300 hover:bg-zinc-50 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-zinc-400/35 focus-visible:ring-offset-1 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续走 execCommand 兼容路径（http 部署下 clipboard API 不可用）。
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

async function downloadFile(contractId: number, format: "docx" | "pdf") {
  const response = await fetch(`/api/quote-contract/${contractId}/${format}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!response.ok) {
    let message = `下载失败（${response.status}）`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // 保留默认提示。
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const fallback = /filename="([^"]+)"/.exec(disposition);
  const filename = utf8 ? decodeURIComponent(utf8[1]) : fallback?.[1] ?? `服务销售合同.${format}`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-zinc-100 py-1.5 last:border-b-0">
      <span className="text-[11px] tracking-[0.06em] text-zinc-500">{label}</span>
      <span className="text-right text-[12.5px] leading-5 text-zinc-800">{value || "-"}</span>
    </div>
  );
}

/** 合同正文区块：序号 + 标题 + 细分隔线；带 scroll-margin 供目录跳转，打印时保持层级。 */
function Section({ index, title, hint, children }: { index: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={`contract-section-${index}`} className="scroll-mt-24">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-zinc-100 pb-2">
        <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[5px] bg-red-50 px-1 text-[10px] font-semibold text-red-600">{index}</span>
        <h2 className="text-[13px] font-semibold tracking-[0.01em] text-zinc-900">{title}</h2>
        {hint && <span className="ml-auto text-[10px] uppercase tracking-[0.14em] text-zinc-400">{hint}</span>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** 条款正文：按换行拆段，编号行做悬挂缩进，长文更好读。 */
function ClauseBody({ text }: { text: string }) {
  const paragraphs = text.split(/\n+/).map(line => line.trim()).filter(Boolean);
  return (
    <div className="space-y-1.5 text-[13px] leading-7 text-zinc-700">
      {paragraphs.map((line, index) => (
        // 仅编号条款做悬挂缩进；普通段落保持自然换行
        <p key={index} className={/^\d+[.、)）]/.test(line) ? "pl-5 -indent-5" : undefined}>{line}</p>
      ))}
    </div>
  );
}

/** 状态轨迹：草稿 → 已定稿 → 已签署；已作废单独红色提示，不进入轨迹。 */
function StatusTrail({ status }: { status: ContractStatus }) {
  if (status === "void") {
    return (
      <span className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs text-red-700">
        <span aria-hidden className="size-1.5 rounded-full bg-red-500" />
        合同已作废，正文锁定为只读
      </span>
    );
  }
  const currentIndex = status === "draft" ? 0 : status === "finalized" ? 1 : 2;
  return (
    <ol aria-label="合同状态进度" className="flex flex-wrap items-center gap-1.5">
      {STATUS_STEPS.map((step, index) => {
        const done = index < currentIndex || (status === "signed" && index === currentIndex);
        const active = index === currentIndex && status !== "signed";
        return (
          <li key={step.key} className="flex items-center gap-1.5" aria-current={active ? "step" : undefined}>
            {index > 0 && <span aria-hidden className={cn("h-px w-4", done ? "bg-zinc-300" : "bg-zinc-200")} />}
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums transition-colors",
                done && "bg-zinc-900 text-white",
                active && "bg-red-600 text-white ring-4 ring-red-50",
                !done && !active && "border border-dashed border-zinc-300 bg-white text-zinc-400",
              )}
            >
              {done ? <Check className="size-3" aria-hidden /> : index + 1}
            </span>
            <span className={cn("text-xs", active ? "font-medium text-zinc-900" : done ? "text-zinc-600" : "text-zinc-400")}>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset", STATUS_CLASS[status] ?? "bg-zinc-100 text-zinc-600 ring-zinc-200")}>
      <span aria-hidden className={cn("size-1.5 rounded-full", STATUS_DOT[status] ?? "bg-zinc-400")} />
      {label}
    </span>
  );
}

export default function QuoteContract() {
  const { contractId } = useParams();
  const id = Number(contractId);
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const detail = trpc.quoteContract.get.useQuery({ contractId: id }, { enabled: Number.isFinite(id), retry: false });
  const reviewFeed = trpc.quoteContract.reviewFeed.useQuery({ contractId: id }, { enabled: Number.isFinite(id) && !!detail.data, retry: false });
  const saveDraft = trpc.quoteContract.saveDraft.useMutation();
  const changeStatus = trpc.quoteContract.changeStatus.useMutation();
  const regenerate = trpc.quoteContract.regenerate.useMutation();
  const copyTextQuery = trpc.quoteContract.copyText.useQuery({ contractId: id }, { enabled: false });
  const aiReview = useQuoteAiTask("contractReview", {
    scope: String(id), enabled: !!detail.data,
    accept: input => input.editToken === detail.data?.editToken && input.revisionNo === detail.data?.revisionNo,
    onPartial: result => setReview(result),
    onSuccess: result => {
      setReview(result);
      void utils.quoteContract.reviewFeed.invalidate({ contractId: id });
      // 用户已经在编辑/采纳时不要把本地批注状态重置掉；新结果只作为带提示的参考。
      if (!dirty) {
        setDismissedAnnotations([]);
        setAppliedAnnotations({});
        setAnnotationErrors({});
        setAnnotationMode("annotate");
      }
    },
    onError: error => setReviewError(error.message),
  });
  /** 单条批注重生成：复用合同审查任务通道，scope 独立，避免覆盖整份审查结果。 */
  const aiReviewItem = useQuoteAiTask("contractReview", {
    scope: `${id}:annotation`, enabled: !!detail.data?.editable,
    accept: input => input.contractId === id && input.editToken === detail.data?.editToken && input.revisionNo === detail.data?.revisionNo
      && !!input.focus?.annotationId && input.focus.clauseText === currentAnnotationDocument.current.content?.clauses[input.focus.clauseKey]?.trim(),
    onSuccess: (result, input) => {
      const suggestion = result.source !== "rule" && result.sections.annotations[0]?.suggestion;
      if (input.focus && suggestion) {
        setFocusedProposal({ ...input, focus: input.focus, suggestion });
        void utils.quoteContract.reviewFeed.invalidate({ contractId: id });
      }
    },
  });
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const companyQuery = trpc.quoteContract.template.useQuery(undefined, { enabled: isAdmin, retry: false });
  const saveCompany = trpc.quoteContract.saveCompany.useMutation();
  const [companyOpen, setCompanyOpen] = useState(false);
  const [companyDraft, setCompanyDraft] = useState<CompanyDraft>({
    name: "", address: "", taxNo: "", bankName: "", bankAccount: "", bankCode: "",
    contactName: "", contactPhone: "", contactEmail: "",
  });

  const [draftContent, setDraftContent] = useState<ContractContent | null>(null);
  const [dirty, setDirty] = useState(false);
  const [draftEditToken, setDraftEditToken] = useState<string | null>(null);
  const notify = useNotify();
  // 历史调用点继续用 setMessage(tone/text) 表达结果，实际统一走右上角通知中心。
  const setMessage = useCallback((message: { tone: "ok" | "error"; text: string } | null) => {
    if (!message) return;
    if (message.tone === "ok") notify.success(message.text);
    else notify.error(message.text);
  }, [notify]);  const [busy, setBusy] = useState<"" | "word" | "pdf" | "copy" | "regenerate">("");
  const [manualCopy, setManualCopy] = useState<{ open: boolean; text: string }>({ open: false, text: "" });
  const [confirmAction, setConfirmAction] = useState<null | "void" | "regenerate">(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [reviewState, setReview] = useState<ContractAiReviewResult | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  /** 批注视图：审查结果到达后默认展示正文批注；可切回编辑。 */
  const [annotationMode, setAnnotationMode] = useState<"annotate" | "edit">("annotate");
  const [dismissedAnnotations, setDismissedAnnotations] = useState<string[]>([]);
  const [appliedAnnotations, setAppliedAnnotations] = useState<Record<string, AppliedAnnotation>>({});
  const [regeneratingAnnotationId, setRegeneratingAnnotationId] = useState<string | null>(null);
  const [annotationErrors, setAnnotationErrors] = useState<Record<string, string>>({});
  const [focusedProposal, setFocusedProposal] = useState<{ contractId: number; editToken: string; revisionNo: number; focus: ContractReviewFocus; suggestion: string } | null>(null);

  const doc = detail.data;
  const liveReview = aiReview.input?.editToken === doc?.editToken && aiReview.input?.revisionNo === doc?.revisionNo ? reviewState : null;
  const feedData = reviewFeed.data;
  const feedReview: ContractAiReviewResult | null = feedData?.primary ? {
    source: feedData.primary.source,
    author: feedData.primary.author,
    agentLatencyMs: null,
    sections: {
      conclusion: feedData.primary.conclusion,
      mustFix: feedData.primary.mustFix,
      missing: feedData.primary.missing,
      nextSteps: feedData.primary.nextSteps,
      annotations: feedData.annotations,
    },
  } : null;
  const reviewBase = liveReview ?? feedReview;
  // 当前会话的审查结果优先，再合并共享 feed；同一问题只保留一张卡，作者全部保留。
  const mergedAnnotations = sortReviewAnnotations(mergeReviewAnnotations([
    ...(liveReview?.sections.annotations ?? []),
    ...(feedData?.annotations ?? []),
  ]));

  // 未编辑时直接用服务器正文；编辑后以本地草稿为准（等价于原「数据到达时同步」）
  const content = draftContent ?? detail.data?.content ?? null;
  const currentAnnotationDocument = useRef({ doc, content });
  const focusedRequest = useRef<string | null>(null);
  useLayoutEffect(() => { currentAnnotationDocument.current = { doc, content }; }, [doc, content]);
  const focus = aiReviewItem.input?.focus;
  const usableFocus = !!focus && aiReviewItem.input?.editToken === doc?.editToken && aiReviewItem.input?.revisionNo === doc?.revisionNo
    && aiReviewItem.input?.contractId === id && focus.clauseText === content?.clauses[focus.clauseKey]?.trim();
  const pendingAnnotationId = regeneratingAnnotationId ?? (aiReviewItem.isPending && usableFocus ? focus?.annotationId : undefined);
  const proposal = focusedProposal?.contractId === id && focusedProposal.editToken === doc?.editToken && focusedProposal.revisionNo === doc?.revisionNo
    && focusedProposal.focus.clauseText === content?.clauses[focusedProposal.focus.clauseKey]?.trim() ? focusedProposal : null;
  const reviewAnnotations = mergedAnnotations.map(annotation => proposal
    && proposal.focus.annotationId === annotation.id && proposal.focus.quote === annotation.quote && proposal.focus.occurrence === annotation.occurrence
    && proposal.focus.advice === annotation.advice && proposal.focus.clauseKey === annotation.clauseKey ? { ...annotation, suggestion: proposal.suggestion } : annotation);
  const summaryEntry = (annotation: ContractReviewAnnotation) => `${CONTRACT_CLAUSE_META[annotation.clauseKey].label}：${annotation.advice}`.slice(0, 300);
  const review: ContractAiReviewResult | null = reviewBase ? {
    ...reviewBase,
    sections: {
      ...reviewBase.sections,
      annotations: reviewAnnotations,
      mustFix: reviewAnnotations.filter(annotation => annotation.severity === "must-fix").map(summaryEntry).slice(0, 10),
      missing: reviewAnnotations.filter(annotation => annotation.severity === "suggest").map(summaryEntry).slice(0, 10),
    },
  } : null;
  const reviewParticipants = Array.from(new Map(reviewAnnotations.flatMap(annotation => annotation.authors).map(author => [author.userId, author])).values());
  const isMyAnnotation = (annotation: ContractReviewAnnotation) => !!user?.id && annotation.authors.some(author => author.userId === user.id);
  const activeAnnotations = reviewAnnotations.filter(annotation => !dismissedAnnotations.includes(annotation.id));
  const annotationOrdinals: Record<string, number> = {};
  activeAnnotations.forEach((annotation, index) => { annotationOrdinals[annotation.id] = index + 1; });

  const runAiReview = useCallback(async () => {
    setReviewError("");
    if (dirty) {
      setMessage({ tone: "error", text: "请先保存正文修改，再重新审查" });
      return;
    }
    setReview(null);
    setFocusedProposal(null);
    setDismissedAnnotations([]);
    setAppliedAnnotations({});
    setAnnotationErrors({});
    setAnnotationMode("annotate");
    try {
      if (!doc) return;
      const result = await aiReview.mutateAsync({ contractId: id, editToken: doc.editToken, revisionNo: doc.revisionNo });
      setReview(result);
    } catch (error) {
      setReviewError((error as Error).message || "AI 审查失败，请稍后重试");
    }
  }, [aiReview, id, doc, dirty]);

  const copy = async () => {
    setMessage(null);
    setBusy("copy");
    try {
      const output = (await copyTextQuery.refetch()).data;
      if (!output) throw new Error("合同正文获取失败");
      const ok = await copyText(output.text);
      if (ok) {
        setMessage({ tone: "ok", text: "合同正文已复制到剪贴板" });
      } else {
        setManualCopy({ open: true, text: output.text });
        setMessage({ tone: "error", text: "浏览器拒绝了剪贴板访问，请在弹窗中手动复制" });
      }
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "复制失败" });
    } finally {
      setBusy("");
    }
  };
  const download = async (format: "docx" | "pdf") => {
      setMessage(null);
      setBusy(format === "docx" ? "word" : "pdf");
      try {
        await downloadFile(id, format);
        setMessage({ tone: "ok", text: `已下载 ${format === "docx" ? "Word" : "PDF"} 服务销售合同` });
      } catch (error) {
        setMessage({ tone: "error", text: (error as Error).message || "下载失败" });
      } finally {
        setBusy("");
      }
    };

  const save = async () => {
    if (!content || !doc) return;
    const appliedCount = Object.keys(appliedAnnotations).length;
    setMessage(null);
    try {
      await saveDraft.mutateAsync({ contractId: id, content, editToken: draftEditToken ?? doc.editToken });
      setDirty(false);
      await utils.quoteContract.get.invalidate({ contractId: id });
      await utils.quoteContract.reviewFeed.invalidate({ contractId: id });
      setDraftContent(null);
      setDraftEditToken(null);
      setAppliedAnnotations({});
      setDismissedAnnotations([]);
      setAnnotationErrors({});
      setMessage({ tone: "ok", text: appliedCount > 0 ? `合同正文已保存；已采纳 ${appliedCount} 条批注，如需继续审查请重新运行` : "合同正文已保存" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "保存失败" });
    }
  };

  const setStatus = async (status: ContractStatus, note?: string) => {
    if (!doc) return;
    if (status === "finalized" && dirty) {
      setMessage({ tone: "error", text: "请先保存正文修改，再定稿" });
      return;
    }
    setMessage(null);
    try {
      await changeStatus.mutateAsync({ contractId: id, status, note, editToken: doc.editToken });
      await utils.quoteContract.get.invalidate({ contractId: id });
      await utils.quoteContract.reviewFeed.invalidate({ contractId: id });
      setMessage({ tone: "ok", text: "合同状态已更新" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "状态更新失败" });
    }
  };

  const regen = async () => {
    if (!doc) return;
    setMessage(null);
    setBusy("regenerate");
    try {
      const result = await regenerate.mutateAsync({ quoteId: doc.quoteId });
      setDirty(false);
      navigate(`/contracts/${result.contractId}`);
      setMessage({ tone: "ok", text: `已从报价 ${doc.quoteNo} 重新生成新版本 ${result.contractNo}` });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "重新生成失败" });
    } finally {
      setBusy("");
    }
  };

  const runConfirmed = async () => {
    const action = confirmAction;
    setConfirmAction(null);
    if (action === "void") await setStatus("void", "作废");
    if (action === "regenerate") await regen();
  };

  const openCompany = () => {
    const company = companyQuery.data?.company;
    setCompanyDraft({
      name: company?.name ?? "",
      address: company?.address ?? "",
      taxNo: company?.taxNo ?? "",
      bankName: company?.bankName ?? "",
      bankAccount: company?.bankAccount ?? "",
      bankCode: company?.bankCode ?? "",
      contactName: company?.contactName ?? "",
      contactPhone: company?.contactPhone ?? "",
      contactEmail: company?.contactEmail ?? "",
    });
    setCompanyOpen(true);
  };

  const saveCompanyInfo = async () => {
    setMessage(null);
    try {
      await saveCompany.mutateAsync(companyDraft);
      await Promise.all([utils.quoteContract.get.invalidate({ contractId: id }), companyQuery.refetch()]);
      setCompanyOpen(false);
      setMessage({ tone: "ok", text: "乙方抬头与收款账户已更新" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "保存失败" });
    }
  };

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
        <button
          type="button"
          onClick={() => navigate("/contracts")}
          className="-ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> 返回合同列表
        </button>
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="flex items-center gap-2 font-medium">
            <AlertTriangle className="size-4" aria-hidden /> 合同加载失败
          </p>
          <p className="mt-1 text-[13px]">{(detail.error as unknown as Error)?.message || "请稍后重试"}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => navigate("/quotes")}>打开报价列表</Button>
            <Button size="sm" variant="ghost" onClick={() => void detail.refetch()}>重试</Button>
          </div>
        </div>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6" aria-busy="true">
        <div className="h-3 w-24 rounded bg-zinc-100" />
        <div className="space-y-2">
          <div className="h-7 w-2/3 rounded bg-zinc-100" />
          <div className="h-3 w-1/2 rounded bg-zinc-100" />
        </div>
        <div className="h-72 rounded-xl border border-zinc-200 bg-white" />
        <p role="status" className="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> 合同加载中…
        </p>
      </div>
    );
  }

  const editing = doc.editable && dirty;
  /** 统一改正文快照：首次编辑时以服务器 content 为基底，避免草稿为空导致改动丢失。 */
  const patchContent = (updater: (current: ContractContent) => ContractContent) => {
    setDraftEditToken(prev => prev ?? doc.editToken);
    setDraftContent(prev => updater(prev ?? doc.content));
    setDirty(true);
  };
  const patchMeta = (key: keyof ContractContent["meta"], value: string) => {
    patchContent(current => ({ ...current, meta: { ...current.meta, [key]: value } }));
  };
  const patchAcceptance = (key: keyof ContractContent["acceptance"], value: string) => {
    patchContent(current => ({ ...current, acceptance: { ...current.acceptance, [key]: value } }));
  };

  /** 有批注且处于批注视图（或正文只读）时，正文用带高亮的只读渲染；编辑视图仍走原 Textarea。 */
  const showAnnotationLayer = activeAnnotations.length > 0 && (annotationMode === "annotate" || !doc.editable);
  const bodyEditable = doc.editable && !showAnnotationLayer;
  const clauseText = (key: ContractClauseKey) => content?.clauses[key] ?? doc.content.clauses[key] ?? "";
  const clauseAnnotationItems = (key: ContractClauseKey) => activeAnnotations.filter(annotation => annotation.clauseKey === key);
  const annotationCountForClause = (key?: ContractClauseKey) => key ? clauseAnnotationItems(key).length : 0;
  const annotationGridClass = (key: ContractClauseKey) => showAnnotationLayer && clauseAnnotationItems(key).length > 0
    ? "xl:grid xl:grid-cols-[minmax(0,1fr)_280px] xl:items-start xl:gap-6 print:grid-cols-1"
    : undefined;

  const scrollToAnnotation = (annotationId: string) => {
    document.getElementById(`contract-annotation-${annotationId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const clearAnnotationError = (annotationId: string) => {
    setAnnotationErrors(current => {
      if (!current[annotationId]) return current;
      const next = { ...current };
      delete next[annotationId];
      return next;
    });
  };
  const setAnnotationError = (annotationId: string, text: string) => {
    setAnnotationErrors(current => ({ ...current, [annotationId]: text }));
  };

  const applyAnnotation = (annotation: ContractReviewAnnotation, edit?: { mode: "replace" | "append" | "chapter"; value: string; originalText: string }) => {
    if (!content || !doc.editable || appliedAnnotations[annotation.id]) return false;
    const text = clauseText(annotation.clauseKey);
    const value = (edit?.value ?? annotation.suggestion).trim();
    if (!value) return false;
    if (edit && text !== edit.originalText) {
      setAnnotationError(annotation.id, "这段正文已更新，未覆盖其他修改。请保留输入，关闭后重新打开编辑。");
      return false;
    }
    const mode = edit?.mode ?? (annotation.quote.trim() ? "replace" : "append");
    const result = mode === "chapter" ? { text: value, occurrence: 0 }
      : mode === "append" ? appendSuggestion(text, value)
      : annotationAnchor(text, doc.content.clauses[annotation.clauseKey], annotation) ? replaceQuote(text, annotation.quote, value, annotation.occurrence) : null;
    if (!result) {
      setAnnotationError(annotation.id, "原文位置已变化，未写入正文。请手写修改整段条款。");
      return false;
    }
    const maxLength = annotation.clauseKey === "serviceTerm" ? 4000 : 8000;
    if (result.text === text || result.text.length > maxLength) {
      setAnnotationError(annotation.id, result.text === text ? "正文没有变化，请先修改内容。" : `修改后条款超过 ${maxLength} 字，请缩短后再写入。`);
      return false;
    }
    clearAnnotationError(annotation.id);
    patchContent(current => ({
      ...current,
      clauses: { ...current.clauses, [annotation.clauseKey]: result.text },
    }));
    setAppliedAnnotations(current => ({
      ...current,
      [annotation.id]: {
        mode,
        beforeText: text,
        afterText: result.text,
        suggestion: value,
        occurrence: result.occurrence,
      },
    }));
    setMessage({
      tone: "ok",
      text: `已写入「${CONTRACT_CLAUSE_META[annotation.clauseKey].label}」正文草稿，保存后生效。`,
    });
    return true;
  };

  const undoAnnotation = (annotation: ContractReviewAnnotation) => {
    if (!content) return;
    const applied = appliedAnnotations[annotation.id];
    if (!applied) return;
    const text = clauseText(annotation.clauseKey);
    if (text !== applied.afterText) {
      setAnnotationError(annotation.id, "这段正文还有后续修改，请先撤销后续修改，或手动恢复这处原文。");
      return;
    }
    clearAnnotationError(annotation.id);
    const restored = { ...content, clauses: { ...content.clauses, [annotation.clauseKey]: applied.beforeText } };
    if (draftEditToken === doc.editToken && JSON.stringify(restored) === JSON.stringify(doc.content)) {
      setDraftContent(null);
      setDraftEditToken(null);
      setDirty(false);
    } else patchContent(() => restored);
    setAppliedAnnotations(current => {
      const nextApplied = { ...current };
      delete nextApplied[annotation.id];
      return nextApplied;
    });
    setMessage({ tone: "ok", text: "已撤销这条批注对正文的修改。" });
  };

  const dismissAnnotation = (annotationId: string) => {
    if (appliedAnnotations[annotationId]) {
      setAnnotationError(annotationId, "请先撤销修改，再撤回这条批注。");
      return;
    }
    setDismissedAnnotations(current => current.includes(annotationId) ? current : [...current, annotationId]);
    clearAnnotationError(annotationId);
    setMessage({ tone: "ok", text: "已撤回这条批注，可在审查卡中恢复。" });
  };

  const restoreDismissedAnnotations = () => {
    setDismissedAnnotations([]);
    setMessage({ tone: "ok", text: "已恢复撤回的批注。" });
  };

  const regenerateAnnotation = async (annotation: ContractReviewAnnotation) => {
    if (!doc.editable || appliedAnnotations[annotation.id] || pendingAnnotationId || focusedRequest.current) return;
    const originalText = clauseText(annotation.clauseKey);
    focusedRequest.current = annotation.id;
    setRegeneratingAnnotationId(annotation.id);
    clearAnnotationError(annotation.id);
    try {
      const result = await aiReviewItem.mutateAsync({
        contractId: id,
        editToken: doc.editToken,
        revisionNo: doc.revisionNo,
        focus: {
          annotationId: annotation.id,
          clauseKey: annotation.clauseKey,
          clauseText: originalText,
          quote: annotation.quote,
          occurrence: annotation.occurrence,
          advice: annotation.advice,
          severity: annotation.severity,
        },
      });
      const latest = currentAnnotationDocument.current;
      if (latest.doc?.editToken !== doc.editToken || latest.doc?.id !== doc.id) return;
      if (latest.content?.clauses[annotation.clauseKey] !== originalText) {
        setAnnotationError(annotation.id, "生成期间正文已变化，未覆盖你的修改。");
        return;
      }
      const next = result.sections.annotations?.[0];
      if (result.source === "rule" || !next?.suggestion) {
        setAnnotationError(annotation.id, result.sections.conclusion || "AI 未返回可用文字，可手写修改。");
        return;
      }
      setReview(current => current ? {
        ...current,
        sections: {
          ...current.sections,
          annotations: (current.sections.annotations ?? []).map(item => item.id === annotation.id && item.quote === annotation.quote && item.occurrence === annotation.occurrence
            && item.clauseKey === annotation.clauseKey && item.advice === annotation.advice ? { ...item, suggestion: next.suggestion } : item),
        },
      } : current);
    } catch (error) {
      setAnnotationError(annotation.id, (error as Error).message || "重新生成失败，请稍后重试。");
    } finally {
      focusedRequest.current = null;
      setRegeneratingAnnotationId(null);
    }
  };

  const annotationRail = (key: ContractClauseKey) => {
    const items = clauseAnnotationItems(key);
    if (!showAnnotationLayer || items.length === 0) return null;
    return (
      <ClauseAnnotationRail clauseKey={key} count={items.length}>
        {items.map(annotation => (
          <AnnotationCard
            key={annotation.id}
            annotation={annotation}
            ordinal={annotationOrdinals[annotation.id] ?? 0}
            clauseLabel={CONTRACT_CLAUSE_META[key].label}
            text={clauseText(key)}
            baseline={doc.content.clauses[key]}
            applied={appliedAnnotations[annotation.id]}
            canEdit={doc.editable}
            isMine={isMyAnnotation(annotation)}
            pending={pendingAnnotationId === annotation.id}
            aiBusy={!!pendingAnnotationId}
            status={aiReviewItem.timing?.queueMs == null && !aiReviewItem.isSubmitting ? "AI 等待执行" : "AI 正在准备建议"}
            error={annotationErrors[annotation.id]}
            onApply={edit => applyAnnotation(annotation, edit)}
            onUndo={() => undoAnnotation(annotation)}
            onRegenerate={() => void regenerateAnnotation(annotation)}
            onDismiss={() => dismissAnnotation(annotation.id)}
          />
        ))}
      </ClauseAnnotationRail>
    );
  };

  const clauseContent = (key: ContractClauseKey, label: string) => {
    if (bodyEditable) {
      return (
        <Textarea
          value={content?.clauses[key] ?? ""}
          onChange={event => patchContent(current => ({ ...current, clauses: { ...current.clauses, [key]: event.target.value } }))}
          className="min-h-[132px] border-zinc-200 bg-white text-[13px] leading-7"
          aria-label={label}
          maxLength={8000}
        />
      );
    }
    if (showAnnotationLayer) {
      return (
        <AnnotatedClauseBody
          text={clauseText(key)}
          baseline={doc.content.clauses[key]}
          annotations={clauseAnnotationItems(key)}
          appliedBy={appliedAnnotations}
          ordinals={annotationOrdinals}
          onSelect={scrollToAnnotation}
        />
      );
    }
    return <ClauseBody text={doc.content.clauses[key]} />;
  };

  return (
    <div className="quote-theme contract-stagger mx-auto w-full max-w-6xl space-y-6 pb-6">
      {/* 返回 + 页头 + 动作 */}
      <button
        type="button"
        onClick={() => navigate("/contracts")}
        className="-ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 print:hidden"
      >
        <ArrowLeft className="size-3.5" aria-hidden /> 返回合同列表
      </button>

      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <span aria-hidden className="mb-3 block h-[2px] w-8 rounded-full bg-red-600" />
          <p className="flex items-center gap-2.5 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">
            <FileSignature className="size-4" aria-hidden />
            CONTRACT DRAFT
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-zinc-900 sm:text-[28px]">
              服务销售合同
            </h1>
            <StatusBadge status={doc.status} label={doc.statusLabel} />
          </div>
          {/* 元信息：桌面全量一行；手机只留 3 项（合同号 / 报价号 / 客户），其余收进 title */}
          <div
            className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500"
            title={`负责人 ${doc.ownerName}\n出具日期 ${doc.issuedOn}\n最后更新 ${formatDateTime(doc.updatedAt)}`}
          >
            <span className="font-mono tabular-nums text-zinc-500">{doc.contractNo}</span>
            <span aria-hidden className="text-zinc-300 hidden sm:inline">·</span>
            <span className="hidden sm:inline">
              依据报价{" "}
              <button
                type="button"
                onClick={() => navigate(`/quotes/${doc.quoteId}`)}
                className="font-mono underline underline-offset-4 transition-colors hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                {doc.quoteNo}
              </button>
              （v{doc.revisionNo}）
            </span>
            <span className="sm:hidden">
              报价{" "}
              <button
                type="button"
                onClick={() => navigate(`/quotes/${doc.quoteId}`)}
                className="font-mono underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                {doc.quoteNo}
              </button>
            </span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span>{doc.customerName}</span>
            <span aria-hidden className="text-zinc-300 hidden lg:inline">·</span>
            <span className="hidden lg:inline">负责人 {doc.ownerName}</span>
            <span aria-hidden className="text-zinc-300 hidden lg:inline">·</span>
            <span className="hidden lg:inline tabular-nums">出具 {doc.issuedOn}</span>
            <span aria-hidden className="text-zinc-300 hidden lg:inline">·</span>
            <span className="hidden lg:inline tabular-nums">更新 {formatDateTime(doc.updatedAt)}</span>
          </div>
        </div>
        <div className="flex w-full flex-col print:hidden lg:w-auto">
          <div className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1 lg:mx-0 lg:shrink-0 lg:flex-nowrap lg:overflow-visible lg:px-0 lg:pb-0">
          {/* 页头动作与报价详情同规格：主操作 + 次级 + 低频操作收进「更多」；窄屏横向滑动 */}
          <button type="button" onClick={() => download("docx")} disabled={busy !== ""} className={PRIMARY_ACTION_CLASS}>
            {busy === "word" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Download className="size-3.5" aria-hidden />}
            导出 Word
          </button>
          <button type="button" onClick={() => download("pdf")} disabled={busy !== ""} className={SECONDARY_ACTION_CLASS}>
            {busy === "pdf" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Download className="size-3.5" aria-hidden />}
            导出 PDF
          </button>
          <button type="button" onClick={copy} disabled={busy !== ""} className={SECONDARY_ACTION_CLASS}>
            {busy === "copy" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ClipboardCopy className="size-3.5" aria-hidden />}
            复制正文
          </button>
          <div className="relative shrink-0">
            <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
              <DropdownMenuTrigger asChild>
                <button type="button" disabled={busy !== ""} className={SECONDARY_ACTION_CLASS}>
                  <ChevronDown className={`size-3.5 transition-transform duration-200 ${moreOpen ? "rotate-180" : ""}`} aria-hidden />
                  更多
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-48">
                {isAdmin && (
                  <DropdownMenuItem onSelect={() => openCompany()} disabled={busy !== ""}>
                    <Building2 className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />乙方信息
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => setConfirmAction("regenerate")} disabled={busy !== ""}>
                  {busy === "regenerate" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-400" /> : <RotateCcw className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />}从报价重新生成
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          </div>
          <p className="mt-1 text-[11px] text-zinc-400 lg:hidden">左右滑动查看全部操作</p>
        </div>
      </header>

      {/* 状态轨迹 + 状态操作 */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)] print:hidden">
        <div className="flex flex-wrap items-center gap-3">
          {/* 氛围插画收进卡内左侧，替代原先挂在页边距外的悬空位置 */}
          <ContractHeaderArt className="hidden w-14 shrink-0 xl:block" />
          <StatusTrail status={doc.status} />
          {doc.statusNote && <span className="text-xs text-zinc-500">备注：{doc.statusNote}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {doc.status === "draft" && (doc.abilities?.canFinalize ?? doc.editable) && (
            <Button size="sm" variant="outline" onClick={() => setStatus("finalized")} disabled={changeStatus.isPending}>
              <Send aria-hidden /> 定稿
            </Button>
          )}
          {doc.status === "finalized" && (
            <>
              {(doc.abilities?.canSign ?? doc.abilities?.canFinalize ?? doc.editable) && (
                <Button size="sm" variant="outline" onClick={() => setStatus("signed")} disabled={changeStatus.isPending}>
                  <FileSignature aria-hidden /> 标记已签署
                </Button>
              )}
              {(doc.abilities?.canManage ?? doc.editable) && (
                <Button size="sm" variant="ghost" onClick={() => setStatus("draft")} disabled={changeStatus.isPending} className="text-zinc-500">
                  退回草稿
                </Button>
              )}
            </>
          )}
          {doc.status !== "void" && doc.status !== "signed" && (doc.abilities?.canManage ?? doc.editable) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmAction("void")}
              disabled={changeStatus.isPending}
              className="text-zinc-500 hover:bg-red-50 hover:text-red-700"
            >
              作废
            </Button>
          )}
          {doc.status === "signed" && <span className="text-xs text-zinc-500">已签署，正文只读</span>}
        </div>
      </section>

      {/* AI 条款审查（中台 agent；打印隐藏）：常驻只留结论摘要，完整清单进报告面板 */}
      <Card data-testid="contract-ai-review" className="border-zinc-200 bg-white shadow-none print:hidden">
        <CardContent className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 ring-1 ring-red-100"><Sparkles className="size-3.5 text-red-600" aria-hidden /></span>
            <p className="text-[13px] font-medium text-zinc-900">AI 条款审查</p>
            {review?.source === "ai-agent" && (
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600 ring-1 ring-zinc-200">中台智能体{review.agentLatencyMs ? ` · ${(review.agentLatencyMs / 1000).toFixed(1)}s` : ""}</span>
            )}
            {review?.source === "ai-model" && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600 ring-1 ring-zinc-200">默认模型审查</span>}
            {review?.source === "rule" && <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-zinc-500 ring-1 ring-zinc-200">规则检查</span>}
            {review?.author && (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-50 px-2 py-0.5 text-[10px] text-zinc-600 ring-1 ring-zinc-200">
                <span className={cn("size-1.5 rounded-full", authorTone(review.author.colorKey).dot)} aria-hidden />
                {review.author.name}
              </span>
            )}
            {review && !review.author && <span className="rounded-full bg-zinc-50 px-2 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-200">未记录批注人</span>}
            <div className="ml-auto flex items-center gap-1.5">
              {review && (
                <Button size="sm" variant="outline" className="h-7 px-2.5 text-[11px]" onClick={() => setReportOpen(true)}>
                  查看报告<ChevronRight className="ml-0.5 size-3" aria-hidden />
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-[11px]"
                onClick={() => void runAiReview()}
                disabled={aiReview.isPending || dirty}
                title={dirty ? "请先保存正文修改，再重新审查" : undefined}
              >
                {aiReview.isPending ? <><Loader2 className="mr-1 size-3 animate-spin" aria-hidden />审查中…</> : <><Sparkles className="mr-1 size-3" aria-hidden />{review ? "重新审查" : "开始审查"}</>}
              </Button>
            </div>
          </div>
          <p className="mt-1 text-[11px] leading-4 text-zinc-400 sm:pl-[38px]">整份审查通常需 30–60 秒；单条批注可直接手写或让 AI 起草。写入草稿后仍需保存，最终由法务或负责人确认。</p>

          <QuoteAiTaskStatus task={aiReview} />
          {reviewError && <p role="alert" className="mt-2 text-[11px] leading-4 text-red-600">{reviewError}</p>}

          {review && (
            <div className="mt-2.5 flex flex-col gap-2 rounded-lg bg-zinc-50/80 px-3 py-2.5 sm:flex-row sm:items-start sm:gap-4">
              <p className="line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-5 text-zinc-700">
                <span className="mr-1 font-medium text-zinc-900">结论</span>
                {review.sections.conclusion}
              </p>
              <div className="flex shrink-0 items-center divide-x divide-zinc-200 py-0.5 text-[11px] tabular-nums text-zinc-500">
                <span className="pr-2.5">必改 <strong className="ml-1 font-medium text-red-600">{review.sections.mustFix.length}</strong></span>
                <span className="px-2.5">建议 <strong className="ml-1 font-medium text-zinc-800">{review.sections.missing.length}</strong></span>
                <span className="pl-2.5">下一步 <strong className="ml-1 font-medium text-zinc-800">{review.sections.nextSteps.length}</strong></span>
              </div>
            </div>
          )}

          {review && (reviewParticipants.length > 0 || feedData?.primary?.stale) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] leading-4 text-zinc-500 sm:pl-[38px]">
              {reviewParticipants.length > 0 && <span className="font-medium text-zinc-600">参与审查</span>}
              {reviewParticipants.map(author => (
                <span key={author.userId} className="inline-flex items-center gap-1">
                  <span className={cn("size-1.5 rounded-full", authorTone(author.colorKey).dot)} aria-hidden />
                  {author.name}
                </span>
              ))}
              {feedData?.primary?.stale && <span className="text-amber-700">合同已更新，以下批注基于旧版本</span>}
            </div>
          )}

          {review && reviewAnnotations.length === 0 && (
            <p className="mt-2 text-[11px] leading-4 text-zinc-400">本次结果是旧版摘要；重新审查后可在合同正文逐条显示批注。</p>
          )}

          {review && reviewAnnotations.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[11px] leading-4">
              <span className="flex items-center gap-1 font-medium text-zinc-700">
                <MessageSquare className="size-3.5 text-red-500" aria-hidden />
                正文批注 {activeAnnotations.length} 条
              </span>
              {dismissedAnnotations.length > 0 && <span className="text-zinc-400">已撤回 {dismissedAnnotations.length}</span>}
              {Object.keys(appliedAnnotations).length > 0 && <span className="text-zinc-600">已采纳 {Object.keys(appliedAnnotations).length}（未保存）</span>}
              {dirty && <span className="text-zinc-600">正文有未保存修改，批注按当前正文重新定位</span>}
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                {dismissedAnnotations.length > 0 && (
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] text-zinc-500" onClick={restoreDismissedAnnotations}>
                    恢复撤回
                  </Button>
                )}
                {doc.editable && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() => setAnnotationMode(current => current === "annotate" ? "edit" : "annotate")}
                  >
                    {annotationMode === "annotate" ? <><Pencil className="mr-1 size-3" aria-hidden />编辑正文</> : <><MessageSquare className="mr-1 size-3" aria-hidden />查看批注</>}
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 合同正文（纸张观感）：页内区块交给整页 contract-stagger，不再单独 rise */}
      <Card className="overflow-hidden border-zinc-200 bg-white shadow-[0_2px_8px_rgba(24,24,27,0.05)] print:border-0 print:shadow-none">
        <CardContent className={cn("mx-auto w-full space-y-7 px-5 py-7 sm:px-10 sm:py-9", showAnnotationLayer ? "max-w-[1060px]" : "max-w-[880px]")}>
          {activeAnnotations.length > 0 && doc.editable && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2 text-[11px] leading-4 text-zinc-600 print:hidden">
              <MessageSquare className="size-3.5 shrink-0 text-red-500" aria-hidden />
              <span className="min-w-0 flex-1">
                {annotationMode === "annotate"
                  ? `正在显示 ${activeAnnotations.length} 条正文批注；点击正文编号，可手写修改或起草建议。写入草稿后请保存正文。`
                  : `正文有 ${activeAnnotations.length} 条批注已收起，切回批注视图可查看位置。`}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 shrink-0 px-2.5 text-[11px]"
                onClick={() => setAnnotationMode(current => current === "annotate" ? "edit" : "annotate")}
              >
                {annotationMode === "annotate" ? <><Pencil className="mr-1 size-3" aria-hidden />编辑正文</> : <><MessageSquare className="mr-1 size-3" aria-hidden />查看批注</>}
              </Button>
            </div>
          )}
          {/* 条款目录：12 节快捷跳转（可横向滚动），打印隐藏 */}
          <nav aria-label="合同章节目录" className="scrollbar-none -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 print:hidden">
            {TOC_ITEMS.map(item => (
              <button
                key={item.index}
                type="button"
                onClick={() => document.getElementById(`contract-section-${item.index}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                <span className="tabular-nums text-zinc-400">{item.index}</span>
                <span className="ml-1">{item.label}</span>
                {annotationCountForClause(item.key) > 0 && (
                  <span className="ml-1 rounded-full bg-zinc-100 px-1 text-[9px] font-semibold tabular-nums text-zinc-600">{annotationCountForClause(item.key)}</span>
                )}
              </button>
            ))}
          </nav>

          {/* 甲乙双方与项目背景（合同抬头，不占章节号） */}
          <div id="contract-section-双方" className="scroll-mt-24 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3">
                <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-400">甲方 / PARTY A</p>
                <p className="mt-1.5 text-[13px] font-medium text-zinc-900">{doc.customer.name}</p>
                <p className="mt-1 text-[11.5px] leading-5 text-zinc-500">
                  联系人 {content?.meta.customerContactText || [doc.customer.contactName, doc.customer.contactPhone, doc.customer.contactEmail].filter(Boolean).join(" · ") || "以签署页为准"}
                </p>
                <p className="mt-0.5 text-[11.5px] leading-5 text-zinc-500">地址 {content?.meta.customerAddress || doc.customer.address || "以双方书面确认的地址为准"}</p>
              </div>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3">
                <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-400">乙方 / PARTY B</p>
                <p className="mt-1.5 text-[13px] font-medium text-zinc-900">{doc.vendor.name}</p>
                <p className="mt-1 text-[11.5px] leading-5 text-zinc-500">
                  联系人 {[doc.vendor.contactName, doc.vendor.contactPhone, doc.vendor.contactEmail].filter(Boolean).join(" · ") || "以签署页为准"}
                </p>
                <p className="mt-0.5 text-[11.5px] leading-5 text-zinc-500">地址 {doc.vendor.address || "—"}</p>
              </div>
            </div>
            {bodyEditable ? (
              <Textarea
                value={content?.background ?? ""}
                onChange={event => patchContent(current => ({ ...current, background: event.target.value }))}
                className="min-h-[72px] border-zinc-200 bg-white text-[13px] leading-7"
                aria-label="项目背景"
                maxLength={2000}
              />
            ) : (
              <p className="text-[12.5px] leading-7 text-zinc-600">{doc.content.background}</p>
            )}
          </div>

          <Section index="一" title="采购及服务内容">
            <div className={cn("min-w-0", annotationGridClass("purchaseService"))}>
              <div className="min-w-0">{clauseContent("purchaseService", "采购及服务内容")}</div>
              {annotationRail("purchaseService")}
            </div>
          </Section>

          <Section index="二" title="服务期限及相关信息">
            <div className={cn("min-w-0", annotationGridClass("serviceTerm"))}>
              <div className="min-w-0">
                {bodyEditable ? (
                  <>
                    <p className="mb-1.5 text-[11px] text-zinc-400">服务期限起止日期直接在条款正文中手动填写，格式不限（如 2026-12-01 或 2026 年 12 月 1 日）。</p>
                    <Textarea
                      value={content?.clauses.serviceTerm ?? ""}
                      onChange={event => patchContent(current => ({ ...current, clauses: { ...current.clauses, serviceTerm: event.target.value } }))}
                      className="min-h-[84px] border-zinc-200 bg-white text-[13px] leading-7"
                      aria-label="服务期限条款"
                      maxLength={4000}
                      placeholder="1. 服务期限：本合同项下服务期限为 ________ 起至 ________ 止。"
                    />
                  </>
                ) : showAnnotationLayer ? (
                  <AnnotatedClauseBody
                    text={clauseText("serviceTerm")}
                    baseline={doc.content.clauses.serviceTerm}
                    annotations={clauseAnnotationItems("serviceTerm")}
                    appliedBy={appliedAnnotations}
                    ordinals={annotationOrdinals}
                    onSelect={scrollToAnnotation}
                  />
                ) : (
                  <ClauseBody text={clauseText("serviceTerm")} />
                )}
              </div>
              {annotationRail("serviceTerm")}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {([
                ["invoiceTaxRate", "发票税率", "服务 6% / 硬件 13%"],
                ["signingPlace", "合同签订地", "北京市海淀区"],
                ["copies", "合同份数", "肆"],
                ["customerContactText", "甲方联系人", "姓名 · 电话 · 邮箱"],
                ["customerAddress", "甲方联系地址", "以双方书面确认的地址为准"],
              ] as Array<[keyof ContractContent["meta"], string, string]>).map(([key, label, placeholder]) => (
                <label key={key} className="block text-[11px] text-zinc-500">
                  <span className="mb-1 block">{label}</span>
                  {bodyEditable ? (
                    <Input
                      value={content?.meta[key] ?? ""}
                      onChange={event => patchMeta(key, event.target.value)}
                      placeholder={placeholder}
                      className="h-9 border-zinc-200 bg-white text-[13px]"
                      aria-label={label}
                      maxLength={80}
                    />
                  ) : (
                    <span className="block text-[13px] text-zinc-800">{content?.meta[key] || "—"}</span>
                  )}
                </label>
              ))}
            </div>
            <div className="mt-3 space-y-1 rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3 text-[12px] leading-6 text-zinc-600">
              <p>甲方指定：{content?.meta.customerContactText || [doc.customer.contactName, doc.customer.contactPhone, doc.customer.contactEmail].filter(Boolean).join(" · ") || "以签署页授权代表为准"}</p>
              <p>乙方指定：{[doc.vendor.contactName, doc.vendor.contactPhone, doc.vendor.contactEmail].filter(Boolean).join(" · ") || "以签署页授权代表为准"}</p>
              <p className="text-[11px] text-zinc-400">任何一方变更服务联系人的，应当于变更前 5 日以书面形式通知另一方。</p>
            </div>
          </Section>

          {CLAUSE_FIELDS.filter(field => field.key !== "purchaseService").map(field => (
            <Section key={field.key} index={field.index} title={field.label}>
              <div className={cn("min-w-0", annotationGridClass(field.key))}>
                <div className="min-w-0">{clauseContent(field.key, field.label)}</div>
                {annotationRail(field.key)}
              </div>
            </Section>
          ))}

          <Section index="签署" title="签署栏">
            <div className="grid gap-4 sm:grid-cols-2">
              {[
                { title: "甲方（盖章）", name: doc.customer.name },
                { title: "乙方（盖章）", name: doc.vendor.name },
              ].map(party => (
                <div key={party.title} className="rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3.5 text-[12.5px] leading-7 text-zinc-700">
                  <p className="font-medium text-zinc-900">{party.title}</p>
                  <p className="mt-2">单位名称：{party.name}</p>
                  <p className="mt-4 flex items-center">
                    授权代表（签字）：
                    <span aria-hidden className="ml-1 inline-block h-4 w-32 border-b border-dashed border-zinc-300" />
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center">
                    日期：
                    <span aria-hidden className="mx-1 inline-block h-4 w-14 border-b border-dashed border-zinc-300" />年
                    <span aria-hidden className="mx-1 inline-block h-4 w-8 border-b border-dashed border-zinc-300" />月
                    <span aria-hidden className="mx-1 inline-block h-4 w-8 border-b border-dashed border-zinc-300" />日
                  </p>
                </div>
              ))}
            </div>
            <div className="mt-3 grid gap-2 rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3 text-[11.5px] leading-6 text-zinc-600 sm:grid-cols-2">
              <p>开户行：{doc.vendor.bankName || "—"}</p>
              <p>账号：{doc.vendor.bankAccount || "—"}</p>
              <p>行号：{doc.vendor.bankCode || "—"}</p>
              <p>税号：{doc.vendor.taxNo || "—"}</p>
            </div>
          </Section>

          <Section index="附件一" title="采购订单" hint="附件一">
            <p className="mb-3 text-[11px] leading-5 text-zinc-500">本采购订单作为主协议附件，是主协议不可分割的一部分；本订单与主协议约定不一致的，以本订单约定为准。</p>
            <h3 className="mb-2 text-[12px] font-semibold text-zinc-900">一、产品明细（年度订阅 / 运维 / 增值服务）</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-[11.5px]">
                <thead>
                  <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[10px] font-medium tracking-[0.06em] text-zinc-500">
                    <th className="w-8 py-2 pl-2 font-medium">序号</th>
                    <th className="w-20 py-2 font-medium">产品类型</th>
                    <th className="py-2 font-medium">服务的名称和描述</th>
                    <th className="w-14 py-2 text-center font-medium">数量</th>
                    <th className="w-24 py-2 text-right font-medium">单价（未税）</th>
                    <th className="w-12 py-2 text-center font-medium">单位</th>
                    <th className="w-24 py-2 text-right font-medium">总价（未税）</th>
                    <th className="w-24 py-2 pr-2 font-medium">备注</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.purchaseOrder.annualLines.length === 0 ? (
                    <tr><td colSpan={8} className="py-4 text-center text-zinc-400">本采购订单不包含年度订阅类产品</td></tr>
                  ) : doc.purchaseOrder.annualLines.map((line, index) => (
                    <tr key={line.key} className="border-b border-zinc-200 align-top">
                      <td className="py-2 pl-2 tabular-nums text-zinc-400">{index + 1}</td>
                      <td className="py-2 text-zinc-600">{line.productType}</td>
                      <td className="break-words py-2 pr-3 font-medium leading-5 text-zinc-900">{line.label}</td>
                      <td className="py-2 text-center tabular-nums text-zinc-600">{line.quantityText}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-zinc-800">{line.unitPriceText}</td>
                      <td className="py-2 text-center text-zinc-500">{line.unitText}</td>
                      <td className="py-2 text-right font-mono font-medium tabular-nums text-zinc-900">{line.totalText}</td>
                      <td className="py-2 pr-2 text-[10.5px] leading-4 text-zinc-500">
                        <span className="line-clamp-2" title={line.remark}>{line.remark}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-2 space-y-1 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2 text-[11.5px] text-zinc-600">
              <InfoRow label="税率" value={doc.purchaseOrder.annualTotals.taxRateText} />
              <InfoRow label="每年总价（未税）" value={doc.purchaseOrder.annualTotals.excludingTaxText} />
              <InfoRow label="每年总价（含税）" value={doc.purchaseOrder.annualTotals.includingTaxText} />
              <InfoRow label="年合计（未税）" value={doc.purchaseOrder.annualTotals.excludingTaxText} />
              <InfoRow label="年合计（含税）" value={doc.purchaseOrder.annualTotals.includingTaxText} />
            </div>

            <h3 className="mb-2 mt-5 text-[12px] font-semibold text-zinc-900">二、定制化服务（按人天）</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-[11.5px]">
                <thead>
                  <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[10px] font-medium tracking-[0.06em] text-zinc-500">
                    <th className="w-8 py-2 pl-2 font-medium">序号</th>
                    <th className="py-2 font-medium">服务的名称和描述</th>
                    <th className="w-16 py-2 text-center font-medium">数量（人天）</th>
                    <th className="w-24 py-2 text-right font-medium">单价（未税）</th>
                    <th className="w-24 py-2 text-right font-medium">总价（未税）</th>
                    <th className="w-16 py-2 pr-2 text-center font-medium">税率</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.purchaseOrder.customLines.length === 0 ? (
                    <tr><td colSpan={6} className="py-4 text-center text-zinc-400">本采购订单不包含定制化服务</td></tr>
                  ) : doc.purchaseOrder.customLines.map((line, index) => (
                    <tr key={line.key} className="border-b border-zinc-200 align-top">
                      <td className="py-2 pl-2 tabular-nums text-zinc-400">{index + 1}</td>
                      <td className="break-words py-2 pr-3 font-medium leading-5 text-zinc-900">{line.label}</td>
                      <td className="py-2 text-center tabular-nums text-zinc-600">{line.quantityText}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-zinc-800">{line.unitPriceText}</td>
                      <td className="py-2 text-right font-mono font-medium tabular-nums text-zinc-900">{line.totalText}</td>
                      <td className="py-2 pr-2 text-center text-zinc-500">{line.taxRateText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-2 space-y-1 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2 text-[11.5px] text-zinc-600">
              <InfoRow label="总价（未税）" value={doc.purchaseOrder.customTotals.excludingTaxText} />
              <InfoRow label="税率" value={doc.purchaseOrder.customTotals.taxRateText} />
              <InfoRow label="总价（含税）" value={doc.purchaseOrder.customTotals.includingTaxText} />
            </div>

            <h3 className="mb-2 mt-5 text-[12px] font-semibold text-zinc-900">三、交付地点及信息</h3>
            <p className="text-[12px] leading-6 text-zinc-600">{doc.purchaseOrder.deliveryText}</p>
            <h3 className="mb-2 mt-4 text-[12px] font-semibold text-zinc-900">四、其他</h3>
            <p className="text-[12px] leading-6 text-zinc-600">本采购订单一式二份，双方各执一份，具有同等法律效力。本订单与主协议约定不一致的，以本订单约定为准。</p>
          </Section>

          <Section index="附件二" title="验收报告" hint="附件二">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-[11.5px]">
                <tbody>
                  <tr className="border-b border-zinc-200">
                    <th className="w-24 bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">合同名称</th>
                    <td className="px-3 py-2 text-zinc-800">{doc.acceptance.contractName}</td>
                    <th className="w-24 bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">合同编号</th>
                    <td className="px-3 py-2 font-mono text-zinc-800">{doc.acceptance.contractNo}</td>
                  </tr>
                  <tr className="border-b border-zinc-200">
                    <th className="bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">服务产品</th>
                    <td colSpan={3} className="px-3 py-2 text-zinc-800">{doc.acceptance.serviceProduct}</td>
                  </tr>
                  <tr className="border-b border-zinc-200">
                    <th className="bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">服务内容</th>
                    <td colSpan={3} className="px-3 py-2 leading-5 text-zinc-700">{doc.acceptance.serviceContent}</td>
                  </tr>
                  <tr className="border-b border-zinc-200">
                    <th className="bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">验收结果</th>
                    <td colSpan={3} className="px-3 py-2">
                      {bodyEditable ? (
                        <div className="space-y-2">
                          <Textarea
                            value={content?.acceptance.resultText ?? ""}
                            onChange={event => patchAcceptance("resultText", event.target.value)}
                            className="min-h-[56px] border-zinc-200 bg-white text-[12px] leading-6"
                            aria-label="验收结果"
                            maxLength={2000}
                          />
                          <Textarea
                            value={content?.acceptance.remark ?? ""}
                            onChange={event => patchAcceptance("remark", event.target.value)}
                            placeholder="不合格情况说明（选填）"
                            className="min-h-[48px] border-zinc-200 bg-white text-[12px] leading-6"
                            aria-label="验收说明"
                            maxLength={2000}
                          />
                        </div>
                      ) : (
                        <p className="whitespace-pre-wrap leading-6 text-zinc-700">{doc.acceptance.resultText}{doc.acceptance.remark ? `\n${doc.acceptance.remark}` : ""}</p>
                      )}
                    </td>
                  </tr>
                  <tr>
                    <th className="bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">服务提供方（盖章）</th>
                    <td className="px-3 py-4 text-zinc-500">签约代表：<span className="mt-6 block">年  月  日</span></td>
                    <th className="bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">服务接受方（盖章）</th>
                    <td className="px-3 py-4 text-zinc-500">签约代表：<span className="mt-6 block">年  月  日</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Section>
        </CardContent>
      </Card>

      {/* 保存条 */}
      {doc.editable && (
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white/95 px-4 py-2.5 shadow-[0_-4px_12px_rgba(24,24,27,0.06)] backdrop-blur print:hidden">
          <span className={cn("flex items-center gap-1.5 text-xs", dirty ? "text-zinc-600" : "text-zinc-500")}>
            {dirty ? <Pencil className="size-3.5 shrink-0" aria-hidden /> : <Check className="size-3.5 shrink-0" aria-hidden />}
            {Object.keys(appliedAnnotations).length > 0
              ? `已采纳 ${Object.keys(appliedAnnotations).length} 条批注，保存后写入正式正文`
              : dirty ? "有未保存的修改" : "正文与保存版本一致"}
          </span>
          <div className="flex items-center gap-2">
            {dirty && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDraftContent(doc.content);
                  setDraftEditToken(null);
                  setDirty(false);
                  setAppliedAnnotations({});
                  setAnnotationErrors({});
                }}
              >
                放弃修改
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={!editing || saveDraft.isPending}>
              {saveDraft.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Save aria-hidden />}
              保存正文
            </Button>
          </div>
        </div>
      )}

      <Dialog open={companyOpen} onOpenChange={setCompanyOpen}>
        <QuoteDialogContent className="max-w-2xl">
          <QuoteDialogHeader
            icon={FileSignature}
            title="乙方信息与收款账户"
            description="写入系统级公司配置，报价单、合同与导出文件同源生效；公司名称须为签署主体全称。"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ["name", "公司名称", "如 北京神州鲲泰信息技术有限公司"],
              ["address", "公司地址", "北京市海淀区上地九街 9 号 3 层 30 号"],
              ["taxNo", "公司税号", "统一社会信用代码"],
              ["bankName", "开户行", "招商银行股份有限公司北京双榆树支行"],
              ["bankAccount", "开户行账号", "110915322310301"],
              ["bankCode", "行号", "308100005086"],
              ["contactName", "乙方联系人", "服务联系人姓名"],
              ["contactPhone", "联系电话", "服务联系人电话"],
              ["contactEmail", "联系邮箱", "用于账号交付与数电发票"],
            ] as Array<[keyof CompanyDraft, string, string]>).map(([key, label, placeholder]) => (
              <label key={key} className="block text-[11px] text-zinc-500">
                <span className="mb-1 block">{label}</span>
                <Input
                  value={companyDraft[key]}
                  onChange={event => setCompanyDraft(prev => ({ ...prev, [key]: event.target.value }))}
                  placeholder={placeholder}
                  className="h-9 border-zinc-200 bg-white text-[13px]"
                  aria-label={label}
                />
              </label>
            ))}
          </div>
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setCompanyOpen(false)}>取消</Button>
            <Button className="w-full sm:w-auto" onClick={() => void saveCompanyInfo()} disabled={saveCompany.isPending || !companyDraft.name.trim()}>
              {saveCompany.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Save aria-hidden />}
              保存
            </Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>

      <Dialog open={manualCopy.open} onOpenChange={open => setManualCopy(prev => ({ ...prev, open }))}>
        <QuoteDialogContent className="max-w-xl">
          <QuoteDialogHeader
            icon={ClipboardCopy}
            title="手动复制合同正文"
            description="浏览器拒绝了剪贴板访问，请在下方文本框中手动复制。"
          />
          <Textarea readOnly value={manualCopy.text} className="min-h-[240px] font-mono text-xs" onFocus={event => event.currentTarget.select()} />
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setManualCopy(prev => ({ ...prev, open: false }))}>关闭</Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>

      <Dialog open={confirmAction !== null} onOpenChange={open => { if (!open) setConfirmAction(null); }}>
        <QuoteDialogContent className="max-w-md">
          <QuoteDialogHeader
            tone={confirmAction === "void" ? "danger" : "brand"}
            icon={confirmAction === "void" ? AlertTriangle : RotateCcw}
            title={confirmAction === "void" ? "确认作废这份合同？" : "从报价重新生成新版本？"}
            description={
              confirmAction === "void"
                ? "作废后合同正文锁定为只读，且无法恢复为草稿或定稿；历史记录仍会保留。"
                : "将基于当前报价的最新内容生成一份新的服务销售合同，现有合同保留不变。"
            }
          />
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setConfirmAction(null)}>取消</Button>
            <Button
              className={confirmAction === "void" ? "w-full bg-red-600 hover:bg-red-700 sm:w-auto" : "w-full sm:w-auto"}
              variant={confirmAction === "void" ? "destructive" : "default"}
              onClick={() => void runConfirmed()}
            >
              {confirmAction === "void" ? "确认作废" : "生成新版本"}
            </Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>

      {/* 审查报告：完整清单在侧栏展开，不把合同正文往下推 */}
      <Sheet open={reportOpen} onOpenChange={setReportOpen}>
        <SheetContent data-testid="contract-ai-review-report" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
          <SheetHeader className="relative border-b border-zinc-100 px-5 py-4 text-left">
            <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-red-600/70 via-red-400/25 to-transparent" />
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-red-50 ring-1 ring-red-100">
                <FileSearch className="size-4 text-red-600" strokeWidth={1.75} aria-hidden />
              </span>
              <div className="min-w-0 flex-1 pr-7">
                <SheetTitle className="text-[15px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">合同审查报告</SheetTitle>
                <SheetDescription className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-zinc-500">
                  <span className="tabular-nums">{doc.contractNo}</span>
                  <span aria-hidden className="size-1 rounded-full bg-zinc-300" />
                  <span>{review?.source === "ai-agent" ? "中台审查" : review?.source === "ai-model" ? "默认模型审查" : "规则检查"}</span>
                  {review?.author && (
                    <>
                      <span aria-hidden className="size-1 rounded-full bg-zinc-300" />
                      <span className="inline-flex items-center gap-1">
                        <span className={cn("size-1.5 rounded-full", authorTone(review.author.colorKey).dot)} aria-hidden />
                        {review.author.name}
                      </span>
                    </>
                  )}
                  {review?.source === "ai-agent" && review.agentLatencyMs ? (
                    <>
                      <span aria-hidden className="size-1 rounded-full bg-zinc-300" />
                      <span className="tabular-nums">{(review.agentLatencyMs / 1000).toFixed(1)}s</span>
                    </>
                  ) : null}
                </SheetDescription>
              </div>
            </div>
          </SheetHeader>
          {review ? (
            <div className="contract-stagger min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 [scrollbar-color:#e4e4e7_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-zinc-200 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5">
              <div className="grid grid-cols-3 divide-x divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
                {([
                  ["必改", review.sections.mustFix.length, "text-red-600", "bg-red-500"],
                  ["建议", review.sections.missing.length, "text-zinc-900", "bg-zinc-400"],
                  ["下一步", review.sections.nextSteps.length, "text-zinc-900", "bg-zinc-400"],
                ] as Array<[string, number, string, string]>).map(([label, value, numberTone, dotTone]) => (
                  <div key={label} className="px-4 py-3">
                    <p className={cn("text-[18px] font-semibold leading-6 tabular-nums", numberTone)}>{value}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
                      <span aria-hidden className={cn("size-1.5 rounded-full", dotTone)} />
                      {label}
                    </p>
                  </div>
                ))}
              </div>
              <section className="rounded-xl border border-zinc-200 bg-white px-4 py-3.5">
                <h3 className="flex items-center gap-2 text-[12px] font-medium text-zinc-900">
                  <span aria-hidden className="flex size-5 items-center justify-center rounded-md bg-red-50 ring-1 ring-red-100">
                    <Scale className="size-3 text-red-600" strokeWidth={1.75} />
                  </span>
                  审查结论
                </h3>
                <p className="mt-2 text-[12.5px] leading-6 text-zinc-600">{review.sections.conclusion}</p>
              </section>
              {activeAnnotations.length > 0 && (
                <section>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-900">
                      <MessageSquare className="size-3.5 text-zinc-400" strokeWidth={1.75} aria-hidden />
                      正文批注
                    </h3>
                    <span className="tabular-nums text-[11px] text-zinc-400">{activeAnnotations.length} 条</span>
                  </div>
                  <ol className="mt-2 divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
                    {activeAnnotations.map((annotation, index) => {
                      const applied = appliedAnnotations[annotation.id];
                      return (
                        <li key={annotation.id}>
                          <button
                            type="button"
                            aria-label={`定位到正文：${CONTRACT_CLAUSE_META[annotation.clauseKey].label}`}
                            onClick={() => {
                              setReportOpen(false);
                              window.setTimeout(() => scrollToAnnotation(annotation.id), 120);
                            }}
                            className="group flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors hover:bg-zinc-50/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-200"
                          >
                            <span className={cn("mt-px flex size-5 shrink-0 items-center justify-center rounded-md text-[10px] font-medium tabular-nums ring-1", applied ? "bg-zinc-50 text-zinc-600 ring-zinc-200" : "bg-zinc-50 text-zinc-500 ring-zinc-200")}>
                              {applied ? <Check className="size-3" aria-hidden /> : annotationOrdinals[annotation.id] ?? index + 1}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] font-medium text-zinc-900">
                                <span className={cn("text-[10px] font-normal", annotation.severity === "must-fix" && !applied ? "text-red-600" : "text-zinc-400")}>{annotation.severity === "must-fix" ? "必改" : "建议"}</span>
                                {CONTRACT_CLAUSE_META[annotation.clauseKey].label}
                                {annotation.authors.map(author => (
                                  <span key={author.userId} className="inline-flex items-center gap-1 rounded-full bg-zinc-50 px-1.5 py-0.5 text-[9.5px] font-normal text-zinc-500 ring-1 ring-zinc-200">
                                    <span className={cn("size-1.5 rounded-full", authorTone(author.colorKey).dot)} aria-hidden />
                                    {author.name}
                                  </span>
                                ))}
                                {annotation.stale && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-normal text-amber-700 ring-1 ring-amber-100">旧版本</span>}
                                {applied && <span className="rounded-full bg-zinc-50 px-1.5 py-0.5 text-[9.5px] text-zinc-600 ring-1 ring-zinc-200">已采纳</span>}
                              </span>
                              <span className="mt-1 line-clamp-2 block text-[12px] leading-5 text-zinc-600">{annotation.advice}</span>
                            </span>
                            <ChevronRight className="mt-1 size-3.5 shrink-0 text-zinc-300 transition-colors group-hover:text-red-500" aria-hidden />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {dismissedAnnotations.length > 0 && (
                    <p className="mt-1.5 text-[10.5px] text-zinc-400">另有 {dismissedAnnotations.length} 条已撤回，可在审查卡中恢复。</p>
                  )}
                </section>
              )}
              <ReviewList title="必改项" items={review.sections.mustFix} tone="red" />
              <ReviewList title="建议补充" items={review.sections.missing} tone="zinc" />
              <ReviewList title="下一步" items={review.sections.nextSteps} tone="zinc" />
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
              <p className="text-[13px] font-medium text-zinc-600">还没有审查结果</p>
              <p className="text-[11px] text-zinc-400">关闭报告后点击「开始审查」</p>
            </div>
          )}
          <SheetFooter className="border-t border-zinc-100 bg-white px-5 py-3">
            <div className="flex w-full flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4">
              <p className="min-w-0 flex-1 text-[10.5px] leading-4 text-zinc-400">采纳批注只改合同正文草稿，不改金额；保存前请逐条核对，最终以法务/负责人确定。</p>
              <Button size="sm" variant="outline" className="h-8 w-full shrink-0 px-3.5 text-[11.5px] sm:w-auto" onClick={() => setReportOpen(false)}>关闭</Button>
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
