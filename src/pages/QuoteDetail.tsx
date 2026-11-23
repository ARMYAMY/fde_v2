import { createBusinessId } from "@/lib/businessId";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { AlertTriangle, ArrowLeft, BookOpen, ChevronDown, ChevronUp, ClipboardList, Clock, Copy, Download, FileSignature, FileSpreadsheet, FileText, FileType, History, Loader2, PencilLine, Printer, ScanEye } from "lucide-react";
import {
  QUOTE_STATUS_LABELS,
  builderTaxConfigFromRules,
  stableStringify,
  type QuoteConfig,
  type QuoteBreakdown,
  type QuoteStatus,
  type PriceBookRules,
  type QuotePresentation,
  type ProjectQuoteConfig,
} from "@contracts/quote";
import { builderItemsToProjectConfig, type FdeAssistantContext, type ProjectQuoteConfigLike } from "@contracts/builder";
import { trpc } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Dialog } from "@/components/ui/dialog";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { QuoteConfirmDialog } from "@/components/quote/QuoteConfirmDialog";
import { QuoteConfigForm } from "@/components/quote/QuoteConfigForm";
import { ProjectConfigForm } from "@/components/quote/ProjectConfigForm";
import { MarginFloorGauge } from "@/components/quote/MarginFloorGauge";
import { QuoteDiffModal } from "@/components/quote/QuoteDiffModal";
import { QuoteStatusTracker } from "@/components/quote/QuoteStatusTracker";
import { EstimatorPanel } from "@/components/quote/EstimatorPanel";
import { QuoteAssistantLauncher } from "@/components/quote/QuoteAssistantLauncher";
import { BuilderPanel } from "@/components/quote/BuilderPanel";
import { BuilderCopilot } from "@/components/quote/BuilderCopilot";
import { QuoteRetroPanel } from "@/components/quote/QuoteRetroPanel";
import { clientQuoteLines, type PresentationMode } from "@contracts/quoteExport";
import { QuoteMemoryPanel } from "@/components/quote/QuoteMemoryPanel";
import { OpenjiuwenKbActionsPanel, QuoteReviewSummary } from "@/components/quote/OpenjiuwenKbActionsPanel";
import { QuotePresentationPanel } from "@/components/quote/QuotePresentationPanel";
import { QuoteToolbarSelect, type QuoteToolbarSelectOption } from "@/components/quote/QuoteToolbarSelect";
import { QuoteMetaDialog } from "@/components/quote/QuoteMetaDialog";
import { QuoteSheetDocument } from "@/components/quote/QuoteSheetDocument";
import { QuotePurchaseOrderDocument } from "@/components/quote/QuotePurchaseOrderDocument";
import { quoteDocumentSnapshot, printQuoteDocument } from "@/components/quote/quoteDocumentSnapshot";
import { buildQuoteWorkbook, quoteWorkbookToArrayBuffer } from "@/components/quote/quoteExportFiles";
import { buildQuoteDocx } from "@/components/quote/quoteDocx";
import { formatDateTime, quoteEventLabel, quoteStatusClass } from "@/lib/quote";
import { formatQuoteMoney } from "@/components/quote/quoteMoney";
import { cn } from "@/lib/utils";

const DOC_FORMAT_OPTIONS: readonly QuoteToolbarSelectOption<"quotation" | "purchase_order">[] = [
  { value: "quotation", label: "报价单（标准）" },
  { value: "purchase_order", label: "采购订单（合同附件一）" },
];

const PRESENTATION_MODE_OPTIONS: readonly QuoteToolbarSelectOption<PresentationMode>[] = [
  { value: "value_pack", label: "模式 A：按模块打包（不显示人天）" },
  { value: "man_day", label: "模式 B：按人天明细（招投标审计）" },
];

export default function QuoteDetail() {
  const { quoteId } = useParams();
  const navigate = useNavigate();
  const id = Number(quoteId);
  const utils = trpc.useUtils();
  const { user, isAdmin } = useAuth();

  const detail = trpc.quote.get.useQuery({ quoteId: id }, { enabled: Number.isFinite(id), retry: false });
  const catalogs = trpc.quote.catalogs.list.useQuery(undefined, { retry: false });
  const companyProfileQuery = trpc.quote.companyProfile.get.useQuery(undefined, { retry: false });
  const activeBook = catalogs.data?.find(book => book.status === "active");
  const activeRules = activeBook?.rulesJson as PriceBookRules | undefined;
  const reviseRoles = useMemo(() => (activeRules?.laborRoles ?? []).map(role => ({
    id: role.key, name: role.name, pricePerDay: role.dailyRate, costPerDay: role.costDailyRate,
  })), [activeRules]);

  const [selectedRevisionNo, setSelectedRevisionNo] = useState<number | null>(null);
  const [reviseOpen, setReviseOpen] = useState(false);
  const [reviseCloseConfirm, setReviseCloseConfirm] = useState(false);
  const [reviseCopilot, setReviseCopilot] = useState(false);
  // 报价参谋（详情页只读答疑）；handoff 记录从助手带进修订弹窗的一次性指令。
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantHandoff, setAssistantHandoff] = useState<string | null>(null);
  const [metaOpen, setMetaOpen] = useState(false);
  const [reviseConfig, setReviseConfig] = useState<QuoteConfig | null>(null);
  const [reviseNote, setReviseNote] = useState("");
  const [reviseBasis, setReviseBasis] = useState<{ expectedRevisionNo: number; sourceRevisionNo: number; sourceTotalCents: number } | null>(null);
  const [reviseBusy, setReviseBusy] = useState(false);
  const [reviseConflict, setReviseConflict] = useState(false);
  const [refreshedRevisionNo, setRefreshedRevisionNo] = useState<number | null>(null);
  const [revisionRefreshBusy, setRevisionRefreshBusy] = useState(false);
  const [revisionRefreshError, setRevisionRefreshError] = useState("");
  const [mixedValid, setMixedValid] = useState(true);
  // 关闭确认：记录打开时的配置签名，关闭时签名变化（或有修订说明）则先确认，防止误触丢编辑。
  const reviseBaselineSignature = useRef("");
  const [retroOpen, setRetroOpen] = useState(false);
  const reviseInFlight = useRef(false);
  const reviseRequestIds = useRef(new Map<string, string>());
  const duplicateRequestIds = useRef(new Map<string, string>());
  const duplicateInFlight = useRef(false);
  const [contractPrompt, setContractPrompt] = useState<null | { checking: boolean; existing: Array<{ id: number; contractNo: string; statusLabel: string }> }>(null);
  const [duplicatePrompt, setDuplicatePrompt] = useState(false);
  const [actionsOverflowOpen, setActionsOverflowOpen] = useState(false);
  const exportInFlight = useRef(false);
  const [exportBusy, setExportBusy] = useState(false);
  const notify = useNotify();
  // BuilderPanel 的有效性回调可重复触发，按内容去重；无效后恢复同一内容也要恢复可保存状态。
  const lastMixedSignature = useRef("");
  const updateMixedRevision = useCallback((config: ProjectQuoteConfigLike | null) => {
    if (reviseInFlight.current) return;
    if (!config) {
      lastMixedSignature.current = "";
      setMixedValid(false);
      return;
    }
    const signature = stableStringify(config);
    setMixedValid(true);
    if (signature === lastMixedSignature.current) return;
    lastMixedSignature.current = signature;
    setReviseConfig(config);
  }, []);
  const reviseTaxConfig = useMemo(() => builderTaxConfigFromRules(activeRules), [activeRules]);
  const preparedReviseConfig = useMemo(() => {
    if (!reviseConfig || reviseConfig.mode !== "project" || !reviseConfig.mixedItems) return reviseConfig;
    try {
      return { ...reviseConfig, ...builderItemsToProjectConfig(reviseConfig.mixedItems, 100 - reviseConfig.manualDiscountPercent, reviseTaxConfig) };
    } catch {
      return null;
    }
  }, [reviseConfig, reviseTaxConfig]);
  const legacyEstimatorEnabled = reviseOpen && reviseConfig?.mode === "project" && !reviseConfig.mixedItems;
  const retro = trpc.quote.retro.list.useQuery(undefined, { enabled: legacyEstimatorEnabled, retry: false });
  const [diffOpen, setDiffOpen] = useState(false);
  const [paperPreview, setPaperPreview] = useState<string | null>(null);
  // A4 预览：生成对客单据快照并在弹窗中查看；入口收在页头「更多」，正文工具栏不再占用按钮位。
  const openPaperPreview = useCallback(async () => {
    try {
      setPaperPreview(await quoteDocumentSnapshot());
    } catch (error) {
      notify.error("A4 预览失败", operationErrorMessage(error), { dedupeKey: "quote-preview-failed" });
    }
  }, [notify]);
  const [presentationMode, setPresentationMode] = useState<"value_pack" | "man_day">("value_pack");
  const [docFormat, setDocFormat] = useState<"quotation" | "purchase_order">("quotation");
  // —— 轻状态条 + 渐进呈现：抽屉与分组展开状态（默认全收起）——
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<"versions" | "history" | null>(null);
  // —— 轻状态条 + 渐进呈现：抽屉与分组展开状态（默认全收起）——


  // 预览走 POST 请求体（quote.preview 已改为 mutation）：整张报价配置不再序列化进
  // GET URL（历史最长约 22KB，经 Apache 时 414）。按内容签名触发 + 400ms 防抖，
  // 避免逐键请求；保存进行中不再发预览，也不因预览未完成而锁死保存。
  const revisePreview = trpc.quote.preview.useMutation({ retry: false });
  const previewSignature = preparedReviseConfig != null && activeBook
    ? `${activeBook.id}:${stableStringify(preparedReviseConfig)}`
    : null;
  useEffect(() => {
    if (!reviseOpen || previewSignature == null || !mixedValid || reviseInFlight.current) return;
    const timer = setTimeout(() => {
      if (!reviseInFlight.current) revisePreview.mutate({ config: preparedReviseConfig!, priceBookId: activeBook?.id });
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviseOpen, previewSignature, mixedValid]);

  const revise = trpc.quote.revise.useMutation({
    onSuccess: async () => {
      await Promise.allSettled([utils.quote.get.invalidate({ quoteId: id }), utils.quote.list.invalidate()]);
      reviseRequestIds.current.clear();
      setReviseOpen(false);
      setReviseNote("");
      setReviseBasis(null);
      setSelectedRevisionNo(null);
      notify.success("修订已保存为新版本", "请核对新版本的审批提示后发送或导出。", { dedupeKey: "quote-revised" });
    },
  });

  const duplicate = trpc.quote.duplicate.useMutation({
    onSuccess: async created => {
      await Promise.allSettled([utils.quote.list.invalidate()]);
      duplicateRequestIds.current.clear();
      navigate(`/quotes/${created.quote.id}`);
    },
    onError: error => notify.error("复制失败", error.message, { dedupeKey: "quote-duplicate-failed" }),
  });

  const createContract = trpc.quoteContract.createFromQuote.useMutation({
    onSuccess: async created => {
      await Promise.allSettled([utils.quoteContract.list.invalidate()]);
      navigate(`/contracts/${created.contractId}`);
    },
    onError: error => notify.error("生成合同失败", error.message, { dedupeKey: "quote-create-contract-failed" }),
  });

  const changeStatus = trpc.quote.changeStatus.useMutation({
    onSuccess: async () => {
      await utils.quote.get.invalidate({ quoteId: id });
      await utils.quote.list.invalidate();
    },
  });

  const recordExport = trpc.quote.recordExport.useMutation({
    onSuccess: () => { void utils.quote.get.invalidate({ quoteId: id }).catch(() => {}); },
  });

  const quote = detail.data?.quote;
  const revisions = detail.data?.revisions ?? [];
  const events = detail.data?.events ?? [];
  const statusEventCount = events.filter(event => event.eventType === "status_changed").length;

  const canEdit = Boolean(quote) && (isAdmin || quote?.ownerUserId === user?.id);
  const revision =
    (selectedRevisionNo == null
      ? null
      : revisions.find(item => item.revisionNo === selectedRevisionNo)) ??
    detail.data?.currentRevision ??
    null;
  const sheetMode =
    revision?.breakdownJson.mode ??
    ("phases" in (revision?.inputJson ?? {}) ? "project" : "product");

  const presentation = (quote?.presentationJson ?? null) as QuotePresentation | null;
  const mixedEditor = Boolean(reviseConfig && reviseConfig.mode === "project" && reviseConfig.mixedItems);
  const locked = quote?.status === "accepted" || quote?.status === "archived";
  const canRevise = canEdit && !locked;
  const savingRevision = reviseBusy || revise.isPending;
  const latestRevisionNo = detail.data?.currentRevision?.revisionNo ?? quote?.currentRevisionNo ?? 0;
  const needsRevisionReview = Boolean(reviseBasis && (reviseConflict || reviseBasis.expectedRevisionNo !== latestRevisionNo));
  // 保存门控单一事实源：所有禁用条件集中在此，并给出对应文案；预览不阻断保存。
  const reviseDirty = reviseOpen && (reviseNote.trim().length > 0 || (preparedReviseConfig != null && stableStringify(preparedReviseConfig) !== reviseBaselineSignature.current));
  const saveBlockReason = !reviseOpen ? null
    : !preparedReviseConfig ? "明细或参数暂不完整，请补全后再保存"
    : !activeBook ? "价目表暂不可用，请刷新后重试"
    : !canRevise ? "报价已成交、归档或无编辑权限"
    : !mixedValid ? "报价明细未通过校验，请修正标出的项"
    : needsRevisionReview ? "需先处理版本冲突提示"
    : reviseBusy || revise.isPending ? "正在保存"
    : reviseInFlight.current ? "正在保存"
    : revisionRefreshBusy ? "正在刷新最新报价"
    : null;
  const canSave = reviseOpen && saveBlockReason === null;
  const gate = revision?.approvalGate;
  const canExportRevision = Boolean(revision && canEdit && gate?.canExport && !gate.costUnknown && (!gate.requiresApproval || gate.approved));
  const exportBlockReason = !canEdit
    ? "仅报价负责人或管理员可对外导出或生成合同，团队成员仍可查看各历史版本。"
    : !gate
      ? "审批信息暂不可用，请刷新后核对，再导出。"
      : gate.costUnknown
        ? "成本待补全：本修订不能导出。请在新价目表补齐内部成本后创建新修订，管理员也不能跳过。"
        : !canExportRevision
          ? `${gate.reasons.includes("below_redline") ? "真实毛利已跌破红线（红线一票否决）；" : gate.reasons.includes("discount") ? "折扣超过审批阈值；" : ""}${gate.belowMarginFloor && !gate.reasons.includes("below_redline") ? "预计毛利低于红线；" : ""}本修订尚未获批准，请先提交审批并等待管理员批准后导出或生成合同。`
          : null;
  // 合同始终基于当前主版本生成：审批门禁按当前版本判断，与页面正在查看的历史版本无关。
  const currentGate = detail.data?.currentRevision?.approvalGate ?? null;
  const contractBlockReason = !revision
    ? "该报价还没有有效版本，不能生成合同。"
    : !canEdit
      ? "仅报价负责人或管理员可对外导出或生成合同，团队成员仍可查看各历史版本。"
      : !currentGate
        ? "审批信息暂不可用，请刷新后核对，再生成合同。"
        : currentGate.costUnknown
          ? "成本待补全：本报价不能生成合同。请在新价目表补齐内部成本后创建新修订。"
          : quote?.status === "pending_approval" || (currentGate.requiresApproval && !currentGate.approved)
            ? "报价尚未审批通过，暂不能生成合同；请等待管理员或指定审批人批准。"
            : null;
  const canGenerateContract = Boolean(revision && contractBlockReason === null);
  const projectSummary = revision?.breakdownJson.projectSummary;
  const costUnknown = Boolean(gate?.costUnknown || revision?.breakdownJson.flags.costUnknown || projectSummary?.missingCostRates || (projectSummary && projectSummary.marginPercent == null));
  const revisionBook = catalogs.data?.find(book => book.id === revision?.priceBookId);
  const revisionRules = revisionBook?.rulesJson as PriceBookRules | undefined;
  const revisionInput = revision?.inputJson as QuoteConfig | undefined;
  const marginFloorPercent = revisionInput?.mode === "project" && revisionInput.mixedConfig
    ? revisionInput.mixedConfig.marginFloorPct
    : revisionRules?.projectSettings?.marginFloorPercent;

  /** 详情页 报价参谋的 grounded 上下文：全部来自既有查询，助手只能引用这些数字作答。 */
  const assistantContext = useMemo<FdeAssistantContext | undefined>(() => {
    if (!quote || !revision) return undefined;
    const totals = revision.breakdownJson.totals;
    return {
      quoteNo: quote.quoteNo,
      title: quote.title,
      customerName: quote.customerName,
      status: quote.status,
      statusLabel: QUOTE_STATUS_LABELS[quote.status as QuoteStatus] ?? quote.status,
      totalCents: totals.totalCents,
      subtotalCents: totals.subtotalCents,
      taxCents: totals.taxCents,
      discountCents: totals.discountCents,
      manualDiscountCents: totals.manualDiscountCents,
      marginCents: projectSummary?.marginCents ?? null,
      marginPercent: projectSummary?.marginPercent ?? null,
      costUnknown,
      belowRedline: projectSummary?.belowMarginFloor ?? undefined,
      redlineBreaches: projectSummary?.redlineBreaches ?? [],
      softwareFloorPct: projectSummary?.softwareFloorPercent ?? marginFloorPercent,
      hardwareFloorPct: projectSummary?.hardwareFloorPercent,
      currentRevisionNo: revision.revisionNo,
      latestRevisionNo,
      revisionCount: revisions.length,
      changeNote: revision.changeNote ?? undefined,
      approvalRequired: gate?.requiresApproval,
      approvalReasons: gate?.reasons,
      exportBlockReason: exportBlockReason ?? undefined,
    };
  }, [quote, revision, revisions.length, projectSummary, costUnknown, marginFloorPercent, latestRevisionNo, gate, exportBlockReason]);

  function selectRevision(revisionNo: number | null) {
    if (exportInFlight.current || reviseInFlight.current) return;
    setSelectedRevisionNo(revisionNo);
  }

  function openRevise() {
    if (!revision || !canRevise || !activeBook || reviseInFlight.current) return;
    setReviseConfig(revision.inputJson as QuoteConfig);
    setReviseBasis({ expectedRevisionNo: latestRevisionNo, sourceRevisionNo: revision.revisionNo, sourceTotalCents: revision.breakdownJson.totals.totalCents });
    setReviseNote("");
    setReviseConflict(false);
    setRefreshedRevisionNo(null);
    setRevisionRefreshError("");
    revise.reset();
    revisePreview.reset();
    setMixedValid(!((revision.inputJson as QuoteConfig).mode === "project" && (revision.inputJson as ProjectQuoteConfig).mixedItems));
    lastMixedSignature.current = "";
    reviseBaselineSignature.current = stableStringify(revision.inputJson);
    setReviseOpen(true);
    // 打开即刷新价目表缓存：弹窗打开期间外部换价目表时，保存/预览用的书不会一直用旧 id。
    void catalogs.refetch().catch(() => undefined);
  }

  function applyEstimatedPhases(phases: ProjectQuoteConfig["phases"]) {
    if (reviseInFlight.current || !canRevise) return;
    setReviseConfig(current =>
      current && current.mode === "project"
        ? { ...current, phases: phases.length ? phases : current.phases }
        : current
    );
  }

  async function saveRevision() {
    // 预览失败/未完成不再阻断保存：服务端 revise 本身会重算并校验金额，文案也承诺可直接保存。
    if (!preparedReviseConfig || !reviseBasis || !canRevise || !activeBook || !mixedValid || needsRevisionReview || reviseInFlight.current) return;
    const note = reviseNote.trim();
    const changeNote = reviseBasis.sourceRevisionNo !== reviseBasis.expectedRevisionNo
      ? `基于历史版本 v${reviseBasis.sourceRevisionNo} 修订${note ? `：${note}` : ""}`
      : note || undefined;
    const payload = { quoteId: id, expectedRevisionNo: reviseBasis.expectedRevisionNo, config: preparedReviseConfig, priceBookId: activeBook.id, changeNote };
    reviseInFlight.current = true;
    setReviseBusy(true);
    try {
      await revise.mutateAsync({ ...payload, requestId: writeRequestId(reviseRequestIds.current, payload, "revise") });
    } catch (error) {
      if (isConflictError(error)) {
        setReviseConflict(true);
        setRefreshedRevisionNo(null);
      }
    } finally {
      reviseInFlight.current = false;
      setReviseBusy(false);
    }
  }

  async function refreshForRevision() {
    if (reviseInFlight.current || revisionRefreshBusy) return;
    setRevisionRefreshBusy(true);
    setRevisionRefreshError("");
    try {
      const [result] = await Promise.all([detail.refetch(), catalogs.refetch()]);
      if (result.error) throw result.error;
      setRefreshedRevisionNo(result.data?.currentRevision?.revisionNo ?? null);
    } catch (error) {
      setRevisionRefreshError(`刷新未完成，编辑内容已保留：${operationErrorMessage(error)}`);
    } finally {
      setRevisionRefreshBusy(false);
    }
  }

  // 预览失败（含价目表被外部更换）时的一键恢复：只刷新价目表缓存并重试预览，不动已编辑内容。
  async function refreshPriceBookForPreview() {
    if (reviseInFlight.current || revisionRefreshBusy) return;
    setRevisionRefreshBusy(true);
    setRevisionRefreshError("");
    try {
      const result = await catalogs.refetch();
      if (result.error) throw result.error;
      revisePreview.reset();
      if (previewSignature != null && mixedValid && preparedReviseConfig != null) {
        revisePreview.mutate({ config: preparedReviseConfig, priceBookId: (catalogs.data?.find(book => book.status === "active"))?.id });
      }
    } catch (error) {
      setRevisionRefreshError(`价目表刷新未完成：${operationErrorMessage(error)}`);
    } finally {
      setRevisionRefreshBusy(false);
    }
  }

  // 关闭前确认：有未保存编辑（含修订说明）时先弹应用内确认框；保存/刷新进行中仍禁止关闭。
  function requestReviseClose() {
    if (reviseInFlight.current || revisionRefreshBusy) return;
    if (reviseDirty) {
      // 确认框自身提升层级（z-60），保证盖在内嵌的助手浮层之上；取消后继续编辑，助手会话不受影响。
      setReviseCloseConfirm(true);
      return;
    }
    closeReviseNow();
  }

  /** 真正关闭修订弹窗：顺手收起弹窗内的助手，避免下次打开残留上一次会话。 */
  function closeReviseNow() {
    setReviseCloseConfirm(false);
    setReviseCopilot(false);
    setAssistantHandoff(null);
    setReviseOpen(false);
  }

  async function createContractDraft() {
    if (!revision || createContract.isPending) return;
    try {
      await createContract.mutateAsync({ quoteId: id });
    } catch {
      // 错误由 react-query 状态与页面提示呈现。
    }
  }

  async function openContractPrompt() {
    if (!revision || !quote || createContract.isPending) return;
    setContractPrompt({ checking: true, existing: [] });
    try {
      const rows = await utils.client.quoteContract.list.query({ search: quote.quoteNo, limit: 10 });
      setContractPrompt({ checking: false, existing: rows.items.filter(item => item.quoteId === id).map(item => ({ id: item.id, contractNo: item.contractNo, statusLabel: item.statusLabel })) });
    } catch {
      setContractPrompt({ checking: false, existing: [] });
    }
  }

  async function duplicateQuote() {
    if (!revision || duplicateInFlight.current) return;
    const payload = { quoteId: id };
    duplicateInFlight.current = true;
    try {
      await duplicate.mutateAsync({ ...payload, requestId: writeRequestId(duplicateRequestIds.current, payload, "duplicate") });
    } catch {
      // 错误由页面展示；相同内容重试沿用 requestId。
    } finally {
      duplicateInFlight.current = false;
    }
  }

  function downloadBlob(blob: Blob, fileName: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function downloadQuotePdf(revisionNo: number) {
    const query = new URLSearchParams({ revisionNo: String(revisionNo), mode: presentationMode });
    const response = await fetch(`/api/quote-document/${id}/pdf?${query.toString()}`, {
      });
    if (!response.ok) {
      let message = `下载失败（HTTP ${response.status}）`;
      try {
        const payload = (await response.json()) as { error?: string };
        if (payload.error) message = payload.error;
      } catch {
        // 保留默认提示。
      }
      throw new Error(message);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const fallback = /filename="([^"]+)"/i.exec(disposition);
    const filename = utf8 ? decodeURIComponent(utf8[1]) : fallback?.[1] ?? `${quote?.quoteNo ?? "报价单"}-报价单.pdf`;
    downloadBlob(await response.blob(), filename);
  }

  async function exportRevision(kind: "print" | "client_pdf" | "client_xlsx" | "client_docx") {
    if (!revision || !quote || exportInFlight.current) return;
    if (!canExportRevision) {
      notify.error("未执行导出", exportBlockReason, { dedupeKey: "quote-export-blocked" });
      return;
    }
    const note = kind === "print" ? "打印报价单" : kind === "client_pdf" ? "导出 PDF 报价单" : kind === "client_xlsx" ? "导出 Excel 报价单" : "导出 Word 报价单";
    exportInFlight.current = true;
    setExportBusy(true);
    // 固定本次留痕的修订，避免等待服务端时页面切到另一个版本后打印。
    setSelectedRevisionNo(revision.revisionNo);
    try {
      await recordExport.mutateAsync({ quoteId: id, revisionNo: revision.revisionNo, note });
    } catch (error) {
      notify.error(
        "未执行导出",
        `${operationErrorMessage(error)}。请核对权限和本修订审批状态后重试。`,
        { dedupeKey: "quote-export-record-failed" },
      );
      exportInFlight.current = false;
      setExportBusy(false);
      return;
    }
    try {
      if (kind === "print") {
        await printQuoteDocument(await quoteDocumentSnapshot());
        notify.success("已打开打印窗口", "本次导出已记录留痕。", { dedupeKey: "quote-export-print" });
      } else if (kind === "client_pdf") {
        await downloadQuotePdf(revision.revisionNo);
        notify.success("PDF 报价单已生成并开始下载", "本次导出已记录留痕。", { dedupeKey: "quote-export-pdf" });
      } else if (kind === "client_docx") {
        const blob = buildQuoteDocx(
          quote,
          revision,
          presentation,
          presentationMode,
          companyProfileQuery.data ?? undefined
        );
        downloadBlob(blob, `${quote.quoteNo}-报价单.docx`);
        notify.success("Word 报价单已生成并开始下载", "本次导出已记录留痕。", { dedupeKey: "quote-export-docx" });
      } else {
        const wb = buildQuoteWorkbook(
          { ...quote, revisionNo: revision.revisionNo },
          revision.breakdownJson,
          presentation,
          presentationMode,
          companyProfileQuery.data ?? undefined
        );
        const buffer = await quoteWorkbookToArrayBuffer(wb);
        downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${quote.quoteNo}-报价单.xlsx`);
        notify.success("Excel 报价单已开始下载", "本次导出已记录留痕。", { dedupeKey: "quote-export-excel" });
      }
    } catch (error) {
      notify.error("导出未完成", `${operationErrorMessage(error)}，请重试。`, { dedupeKey: "quote-export-failed" });
    } finally {
      exportInFlight.current = false;
      setExportBusy(false);
    }
  }

  if (detail.isLoading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-7 w-7 animate-spin text-red-600" />
      </div>
    );
  }
  if (detail.error || !quote) {
    return (
      <Card className="mx-auto mt-16 max-w-xl">
        <CardContent className="space-y-3 p-8 text-center">
          <p className="text-lg font-semibold text-zinc-800">报价无法打开</p>
          <p className="text-sm text-zinc-500">{detail.error?.message ?? "报价不存在"}</p>
          <Button variant="outline" onClick={() => navigate("/quotes")}>
            <ArrowLeft />
            返回报价列表
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="quote-theme contract-stagger mx-auto w-full max-w-6xl space-y-6 pb-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between print:hidden">
        <div>
          <button
            type="button"
            onClick={() => navigate("/quotes")}
            className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回报价列表
          </button>
          <p className="flex items-center gap-2.5 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">
            <img src="/brand/kuntai-wordmark.png" alt="" aria-hidden className="h-4 w-auto object-contain opacity-90" />
            FDE · QUOTATION RECORD
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 className="text-balance text-[22px] font-semibold leading-tight tracking-[-0.025em] text-zinc-900 sm:text-[30px]">{quote.title}</h1>
            <span
              className={`rounded-full px-2.5 py-1 text-xs ${
                quoteStatusClass[quote.status as QuoteStatus] ?? "bg-zinc-100 text-zinc-600"
              }`}
            >
              {QUOTE_STATUS_LABELS[quote.status as QuoteStatus] ?? quote.status}
            </span>
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-500">
            <span className="font-mono text-xs text-zinc-500">{quote.quoteNo}</span>
            <span aria-hidden className="text-zinc-300">·</span>
            {quote.customerGroupId != null ? (
              <Link to={`/customers/${encodeURIComponent(quote.customerName)}`} className="rounded font-medium text-zinc-700 underline-offset-4 transition-colors hover:text-red-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600" title="查看该客户在系统内的全部资料与报价">客户 {quote.customerName}</Link>
            ) : (
              <span>{quote.customerName}</span>
            )}
            <span aria-hidden className="text-zinc-300">·</span>
            <span>负责人 {quote.ownerName || quote.ownerUsername || "-"}</span>
          </p>
          {quote.customerGroupId == null && (
            <p className="mt-1.5 text-xs leading-5 text-zinc-400">该报价还没关联到系统客户，点「基本信息」重选客户即可自动关联。</p>
          )}
        </div>
        {/* 顶部操作栏：单行紧凑布局（窄屏横向滚动而不是换行），主/次按钮样式统一，不再出现按钮掉行或没边框 */}
        <div data-quote-actions role="toolbar" aria-label="报价操作，可左右滑动查看更多" className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1 print:hidden lg:mx-0 lg:shrink-0 lg:flex-nowrap lg:overflow-visible lg:px-0 lg:pb-0">
          <button type="button" onClick={() => { setReviseCopilot(false); setAssistantHandoff(null); openRevise(); }} disabled={!revision || !canRevise || !activeBook || exportBusy || savingRevision} className={PRIMARY_ACTION_CLASS}>
            <PencilLine className={ACTION_ICON_CLASS} />
            修订报价
          </button>
          <div className="relative shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" disabled={exportBusy || recordExport.isPending || !canExportRevision || savingRevision} aria-describedby={exportBlockReason ? "quote-export-block" : undefined} className={SECONDARY_ACTION_CLASS}>
                  {exportBusy ? <Loader2 className={`${ACTION_ICON_CLASS} animate-spin`} /> : <Download className={ACTION_ICON_CLASS} />}
                  导出<ChevronDown className={`${ACTION_ICON_CLASS} transition-transform duration-200 data-[state=open]:rotate-180`} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-48" align="end">
                <DropdownMenuItem onSelect={() => void exportRevision("client_xlsx")} disabled={exportBusy || recordExport.isPending || !canExportRevision || savingRevision}>
                  <FileSpreadsheet className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />导出 Excel
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportRevision("client_pdf")} disabled={exportBusy || recordExport.isPending || !canExportRevision || savingRevision}>
                  <FileText className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />导出 PDF
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportRevision("client_docx")} disabled={exportBusy || recordExport.isPending || !canExportRevision || savingRevision}>
                  <FileType className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />导出 Word
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <button type="button" onClick={() => void openContractPrompt()} disabled={createContract.isPending || !canGenerateContract || exportBusy || savingRevision} title={contractBlockReason ?? undefined} className={SECONDARY_ACTION_CLASS}>
            {createContract.isPending ? <Loader2 className={`${ACTION_ICON_CLASS} animate-spin`} /> : <FileSignature className={ACTION_ICON_CLASS} />}
            生成服务销售合同
          </button>
          {/* 低频操作收进「更多」：操作条保持 修订/导出（Excel·PDF·Word）/生成合同 + 更多 */}
          <div className="relative shrink-0">
            <DropdownMenu open={actionsOverflowOpen} onOpenChange={setActionsOverflowOpen}>
              <DropdownMenuTrigger asChild>
                <button type="button" disabled={exportBusy || savingRevision} className={SECONDARY_ACTION_CLASS}>
                  <ChevronDown className={`${ACTION_ICON_CLASS} transition-transform duration-200 ${actionsOverflowOpen ? "rotate-180" : ""}`} />
                  更多
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-48">
                <DropdownMenuItem onSelect={() => void openPaperPreview()} disabled={!revision || exportBusy || savingRevision}>
                  <ScanEye className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />A4 预览
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportRevision("print")} disabled={exportBusy || recordExport.isPending || !canExportRevision || savingRevision}>
                  <Printer className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />打印
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => navigate(`/quotes/${id}/confirmation`)} disabled={exportBusy || savingRevision}>
                  <ClipboardList className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />客户确认单
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setMetaOpen(true)} disabled={!canRevise || exportBusy || savingRevision}>
                  <PencilLine className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />基本信息
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setDuplicatePrompt(true)} disabled={duplicate.isPending || !revision || exportBusy || savingRevision}>
                  {duplicate.isPending ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-400" /> : <Copy className="h-4 w-4 shrink-0 text-zinc-400 transition-colors group-hover:text-red-600" />}复制为新报价
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
          <p className="mt-1 text-[11px] text-zinc-400 lg:hidden">左右滑动查看全部操作</p>
      </div>
      <QuoteStatusTracker
        key={`${id}:${quote.status}`}
        currentRevisionNo={latestRevisionNo}
        quoteId={id}
        ruleFindings={detail.data?.ruleFindings}
        onViewChecks={() => {
          const section = document.getElementById("quote-preflight");
          section?.focus({ preventScroll: true });
          section?.scrollIntoView({ block: "center" });
        }}
        status={quote.status as QuoteStatus}
        approvalGate={detail.data?.currentRevision?.approvalGate ?? null}
        canApprove={detail.data?.abilities?.canApprove ?? isAdmin}
        approvalAssigneeName={detail.data?.approvalAssigneeName}
        canEdit={canEdit && !savingRevision && !exportBusy}
        isPending={changeStatus.isPending}
        onPrepareChange={() => changeStatus.reset()}
        error={changeStatus.error ? isConflictError(changeStatus.error) ? "报价已更新，未改变状态。请刷新后重新核对当前修订再操作。" : changeStatus.error.message : undefined}
        updatedAt={quote.updatedAt}
        lastEventAt={events[0]?.createdAt ?? null}
        events={events.filter(event => event.eventType === "status_changed").map(event => {
          const metadata = event.metadataJson as { note?: string; from?: QuoteStatus } | null;
          return {
            id: event.id,
            createdAt: event.createdAt,
            actorName: event.actorName,
            actorUsername: event.actorUsername,
            summary: event.summary,
            note: metadata?.note ?? null,
            from: metadata?.from,
          };
        })}
        onChange={input => {
          const deciding = input.status === "approved" || input.returnApproval;
          if (!reviseInFlight.current && !exportInFlight.current && (deciding ? detail.data?.abilities?.canApprove : canEdit)) {
            changeStatus.mutate({ quoteId: id, expectedRevisionNo: latestRevisionNo, ...input });
          }
        }}
      />

      {revision && revision.revisionNo !== latestRevisionNo && <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900 print:hidden">正在查看历史版本 v{revision.revisionNo}。导出使用此版本及其审批结果；修订会基于此历史内容创建新的主版本，并注明来源，仍须核对当前主版本 v{latestRevisionNo}。<button type="button" disabled={exportBusy || savingRevision} onClick={() => selectRevision(null)} className="ml-2 font-medium underline underline-offset-4 disabled:opacity-50">返回最新版本</button></p>}
      {locked && canEdit && <p className="text-xs text-zinc-500 print:hidden">报价已{quote.status === "accepted" ? "成交" : "归档"}，不能修订或修改基本信息与报价单格式；可复制为新报价。</p>}
      {exportBlockReason && <p id="quote-export-block" role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-6 text-amber-900 print:hidden">{exportBlockReason}</p>}

      {duplicate.error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 print:hidden">
          复制失败：{duplicate.error.message}
        </p>
      )}

      {/* 报价单正文：流转操作之后展示报价内容 */}
      <Card className="quote-sheet overflow-hidden border-zinc-200 print:border-0 print:shadow-none">
        {revision && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-zinc-200/80 bg-zinc-50/60 px-4 py-2.5 print:hidden">
            <div className="flex flex-wrap items-center gap-2">
              <QuoteToolbarSelect
                label="单据格式"
                ariaLabel="单据格式"
                value={docFormat}
                options={DOC_FORMAT_OPTIONS}
                onChange={setDocFormat}
                disabled={exportBusy || savingRevision}
                icon={
                  <svg aria-hidden viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                    <path d="M10 9H8" />
                    <path d="M16 13H8" />
                    <path d="M16 17H8" />
                  </svg>
                }
              />
              {docFormat === "quotation" && (
                <QuoteToolbarSelect
                  label="呈现方式"
                  ariaLabel="呈现模式"
                  value={presentationMode}
                  options={PRESENTATION_MODE_OPTIONS}
                  onChange={setPresentationMode}
                  disabled={exportBusy || savingRevision}
                  icon={
                    <svg aria-hidden viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2.4" y="2.4" width="11.2" height="4.2" rx="1.2" />
                      <rect x="2.4" y="9.1" width="5.1" height="4.5" rx="1.2" />
                      <rect x="8.5" y="9.1" width="5.1" height="4.5" rx="1.2" />
                    </svg>
                  }
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span aria-hidden className="hidden h-5 w-px bg-zinc-200 sm:block" />
              <p className="text-[11px] text-zinc-500">价税合计<span className="ml-1.5 text-[17px] font-semibold tracking-[-0.01em] tabular-nums text-zinc-900">{formatQuoteMoney(revision.breakdownJson.totals.totalCents)}</span></p>
              <QuoteAssistantLauncher onClick={() => setAssistantOpen(true)} className="h-8 rounded-lg" />
            </div>
          </div>
        )}
        <CardContent className="p-0">
          {revision ? (
            docFormat === "purchase_order" ? (
              <QuotePurchaseOrderDocument
                quote={quote}
                revision={revision}
                presentation={presentation}
                company={companyProfileQuery.data}
                className="px-5 py-6 sm:px-7 sm:py-7"
              />
            ) : (
              <QuoteSheetDocument
                quote={quote}
                revision={revision}
                presentation={presentation}
                presentationMode={presentationMode}
                company={companyProfileQuery.data}
                className="px-5 py-6 sm:px-7 sm:py-7"
              />
            )
          ) : (
            <p className="p-6 text-sm text-zinc-500">没有可展示的修订版本。</p>
          )}
        </CardContent>
      </Card>

      {/* 发送前检查（规则检查 findings）＋该客户历史参考：一张卡；AI 问答统一走页头「报价参谋」 */}
      <OpenjiuwenKbActionsPanel key={id} quoteId={id} findings={detail.data?.ruleFindings ?? []} />

      {/* —— 底部工作流卡片：审批状态条 + 版本/过程/内部测算抽屉 + 经验记忆与结项复盘，统一收进同一张卡片 —— */}
      <section aria-label="报价流程与复盘" className="quote-flow overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)] print:hidden">
      <WorkflowStatusRow
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen(current => !current)}
        chips={
          <>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${quoteStatusClass[quote.status as QuoteStatus] ?? "bg-zinc-100 text-zinc-600"}`}>
              {QUOTE_STATUS_LABELS[quote.status as QuoteStatus] ?? quote.status}
            </span>
            {revision && <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] text-zinc-500">v{revision.revisionNo}{revisions.length > 1 ? ` / ${revisions.length}` : ""}</span>}
            {exportBlockReason ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] text-amber-800 ring-1 ring-amber-200" title={exportBlockReason}>
                <AlertTriangle className="h-3 w-3" />
                {gate?.costUnknown ? "成本待补全" : gate?.reasons.includes("below_redline") ? "毛利跌破红线" : gate?.belowMarginFloor ? "毛利未达标" : gate?.reasons.includes("discount") ? "折扣超阈值" : "待审批"}
              </span>
            ) : presentation ? (
              <span className="rounded-full bg-zinc-50 px-2.5 py-0.5 text-[11px] text-zinc-400">格式已自动带出</span>
            ) : null}

            {revisions.length > 1 && (
              <button type="button" onClick={() => setDiffOpen(true)} disabled={exportBusy || savingRevision} className="rounded-full px-2.5 py-0.5 text-[11px] text-zinc-500 underline-offset-4 transition-colors hover:bg-zinc-100 hover:text-zinc-800 hover:underline disabled:opacity-50 print:hidden">
                版本对比 v1–v{latestRevisionNo}
              </button>
            )}
            {statusEventCount > 0 && (
              <button type="button" onClick={() => { setDrawerOpen(true); setOpenGroup("history"); }} className="rounded-full px-2.5 py-0.5 text-[11px] text-zinc-500 underline-offset-4 transition-colors hover:bg-zinc-100 hover:text-zinc-800 hover:underline print:hidden">
                过程记录 {statusEventCount}
              </button>
            )}
          </>
        }
      />

      {/* —— 渐进呈现抽屉：仅点「更多」或状态条入口时展开 —— */}
      {drawerOpen && (
        <div id="quote-drawer" className="quote-drawer space-y-3 border-t border-zinc-100 bg-zinc-50/40 p-4 print:hidden">


          <QuotePresentationPanel
            quoteId={id}
            customerName={quote.customerName}
            quoteType={sheetMode}
            totalCents={revision?.breakdownJson.totals.totalCents ?? 0}
            value={quote.presentationJson as QuotePresentation | null}
            canEdit={canRevise && !savingRevision && !exportBusy}
          />

          {revision && revisions.length > 1 && (
            <details open={openGroup === "versions"} onToggle={event => setOpenGroup(event.currentTarget.open ? "versions" : null)} className="rounded-xl border border-zinc-200 bg-white">
              <FlowSummary
                icon={<History className="h-4 w-4 shrink-0 text-zinc-400" />}
                title="版本与追溯"
                hint={`共 ${revisions.length} 个版本 · 当前查看 v${revision.revisionNo}`}
              />
              <div className="space-y-3 border-t border-zinc-100 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-zinc-700">修订版本</span>
                  {revisions.map(item => (
                    <button
                      key={item.revisionNo}
                      type="button"
                      disabled={exportBusy || savingRevision}
                      onClick={() => selectRevision(item.revisionNo)}
                      className={cn(
                        "rounded-full px-3 py-1 text-xs transition-colors",
                        item.revisionNo === revision.revisionNo
                          ? "bg-[#d00018] font-medium text-white"
                          : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
                      )}
                    >
                      v{item.revisionNo}
                    </button>
                  ))}
                  {revisions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setDiffOpen(true)}
                      className="rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                    >
                      并排对比
                    </button>
                  )}
                </div>
                {revision.changeNote && (
                  <p className="rounded-lg bg-zinc-50 px-3 py-2 text-xs leading-5 text-zinc-600">修订说明：{revision.changeNote}</p>
                )}
              </div>
            </details>
          )}

          {revision?.breakdownJson.projectSummary && (
            <details className="rounded-xl border border-zinc-200 bg-white">
              <FlowSummary
                icon={<span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-amber-500" />}
                title="内部测算"
                hint="成本 / 毛利 / 红线，不打印给客户"
              />
              <div className="space-y-3 border-t border-zinc-100 p-4">
                <div className="grid gap-x-6 gap-y-1.5 text-xs text-zinc-600 sm:grid-cols-2">
                  <span>人力报价：<span className="tabular-nums text-zinc-800">{formatQuoteMoney(revision.breakdownJson.projectSummary.laborCents)}</span></span>
                  <span>费用项：<span className="tabular-nums text-zinc-800">{formatQuoteMoney(revision.breakdownJson.projectSummary.expenseCents)}</span></span>
                  <span>管理费与预备金：<span className="tabular-nums text-zinc-800">{formatQuoteMoney(revision.breakdownJson.projectSummary.overheadCents)}</span></span>
                  <span>内部成本：<span className="tabular-nums text-zinc-800">{costUnknown ? "待补全" : formatQuoteMoney(revision.breakdownJson.projectSummary.internalCostCents)}</span></span>
                  <span className={revision.breakdownJson.projectSummary.belowMarginFloor ? "font-medium text-red-700" : ""}>
                    预计毛利：{costUnknown || revision.breakdownJson.projectSummary.marginCents == null || revision.breakdownJson.projectSummary.marginPercent == null ? <span>待补全成本后计算</span> : <><span className="tabular-nums">{formatQuoteMoney(revision.breakdownJson.projectSummary.marginCents)}</span>（{revision.breakdownJson.projectSummary.marginPercent.toFixed(1)}%）</>}
                  </span>
                </div>
                {marginFloorPercent != null ? <MarginFloorGauge
                  marginPercent={costUnknown ? null : revision.breakdownJson.projectSummary.marginPercent}
                  floorPercent={marginFloorPercent}
                /> : <p className="text-xs text-amber-800">历史价目表红线暂不可用，无法判断毛利是否达标。</p>}
                {revision.breakdownJson.lines.some(line => line.category === "tax" && line.amountCents > 0) && (
                  <div className="rounded-lg bg-zinc-50/70 px-3 py-2">
                    <p className="text-[10px] tracking-[0.08em] text-zinc-500">
                      税额构成 · 含税总价 {formatQuoteMoney(revision.breakdownJson.totals.totalCents)} · 税额 {formatQuoteMoney(revision.breakdownJson.totals.taxCents)}
                    </p>
                    <ul className="mt-1 space-y-0.5">
                      {revision.breakdownJson.lines
                        .filter(line => line.category === "tax")
                        .map(line => (
                          <li key={line.key} className="flex items-center justify-between gap-3 text-[11.5px] text-zinc-600">
                            <span className="truncate">{line.label}</span>
                            <span className="shrink-0 tabular-nums">{formatQuoteMoney(line.amountCents)}</span>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}
              </div>
            </details>
          )}

          <details open={openGroup === "history"} onToggle={event => setOpenGroup(event.currentTarget.open ? "history" : null)} className="rounded-xl border border-zinc-200 bg-white">
            <FlowSummary
              icon={<History className="h-4 w-4 shrink-0 text-zinc-400" />}
              title="历史过程"
              hint="状态变更与操作留痕"
            />
            <div className="border-t border-zinc-100 p-4">
              <div className="space-y-3">
                {events.map(event => (
                  <div key={event.id} className="flex gap-3 border-b border-zinc-100 pb-3 last:border-0 last:pb-0">
                    <div className="w-24 shrink-0 text-xs text-zinc-500">{formatDateTime(event.createdAt)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600">
                          {quoteEventLabel[event.eventType] ?? event.eventType}
                        </span>
                        {event.revisionNo != null && (
                          <span className="text-[11px] text-zinc-500">v{event.revisionNo}</span>
                        )}
                        <span className="text-xs text-zinc-500">
                          {event.actorName || event.actorUsername || "系统"}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-zinc-700">{event.summary}</p>
                      <EventMetadata metadata={event.metadataJson as Record<string, unknown> | null} />
                    </div>
                  </div>
                ))}
                {events.length === 0 && (
                  <p className="text-sm text-zinc-500">暂无过程记录。</p>
                )}
              </div>
            </div>
          </details>
        </div>
      )}

        <details className="border-t border-zinc-100">
          <FlowSummary icon={<BookOpen className="h-4 w-4 shrink-0 text-zinc-400" />} title="报价经验与结果记忆" hint="团队共享：成交反馈、客户意见与同类报价参考" />
          <div id="quote-memory" className="border-t border-zinc-100 p-4">
            <QuoteMemoryPanel quoteId={id} revisionNo={revision?.revisionNo} viewerId={user?.id} isAdmin={isAdmin} />
          </div>
        </details>

        {isAdmin && (
          <details className="border-t border-zinc-100" onToggle={event => setRetroOpen(event.currentTarget.open)}>
            <FlowSummary icon={<Clock className="h-4 w-4 shrink-0 text-zinc-400" />} title="结项工时复盘" hint="管理员：校准估期参考" />
            {retroOpen && <div className="border-t border-zinc-100 p-4"><QuoteRetroPanel key={`${id}-${revision?.revisionNo}`} quoteId={id} revisionNo={revision?.revisionNo ?? null} canManage={isAdmin} /></div>}
          </details>
        )}
      </section>

      <Dialog open={paperPreview !== null} onOpenChange={open => { if (!open) setPaperPreview(null); }}>
        <QuoteDialogContent className="sm:max-w-5xl">
          <QuoteDialogHeader
            icon={FileText}
            title="A4 纸面预览"
            description="与 PDF 打印共用同一份报价正文；按浏览器 A4 设置打印。"
          />
          <iframe title="A4 报价单预览" srcDoc={paperPreview ?? ""} className="h-[75vh] w-full border border-zinc-200" />
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setPaperPreview(null)}>关闭</Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>
      <QuoteDiffModal key={revisions.map(item => item.revisionNo).join("-")} revisions={revisions} open={diffOpen} onOpenChange={setDiffOpen} />

      <QuoteMetaDialog
        quoteId={id}
        title={quote.title}
        customerName={quote.customerName}
        customerGroupId={quote.customerGroupId ?? null}
        quoteType={sheetMode}
        open={metaOpen && canRevise}
        onOpenChange={setMetaOpen}
      />

      <Dialog open={reviseOpen} onOpenChange={open => { if (!open) requestReviseClose(); else if (!reviseInFlight.current && !revisionRefreshBusy) setReviseOpen(true); }}>
        <QuoteDialogContent className={cn("flex h-[calc(100dvh-2rem)] max-h-[56rem] flex-col sm:max-w-5xl", mixedEditor && "sm:max-w-6xl")} showCloseButton={!savingRevision && !revisionRefreshBusy} onEscapeKeyDown={event => { if (reviseInFlight.current || revisionRefreshBusy) event.preventDefault(); }} onInteractOutside={event => { if (reviseInFlight.current || revisionRefreshBusy) event.preventDefault(); }}>
          <QuoteDialogHeader
            icon={PencilLine}
            title="修改报价"
            className="shrink-0"
            badge={
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">
                生成新版本 v{(reviseBasis?.expectedRevisionNo ?? latestRevisionNo) + 1}
              </span>
            }
            description={<>基于 v{reviseBasis?.expectedRevisionNo} 修订，按价目表 v{activeBook?.version} 重新计价。{reviseBasis && reviseBasis.sourceRevisionNo !== reviseBasis.expectedRevisionNo ? `内容来自历史版本 v${reviseBasis.sourceRevisionNo}。` : ""}保存后保留历史版本。</>}
          />

          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <fieldset disabled={savingRevision || !canRevise || revisionRefreshBusy} className="min-w-0">
          <div className={`grid gap-6 px-0.5 pr-1 ${mixedEditor ? "grid-cols-1" : "lg:grid-cols-[minmax(0,1fr)_360px]"}`}><div className="space-y-6">
              <ReviseSection step="1" title="调整报价内容" hint="改动实时重算，不会影响当前版本">
                {reviseConfig &&
                  (reviseConfig.mode === "project" ? (
                    reviseConfig.mixedItems ? (
                      <BuilderPanel
                        key={`revision-${reviseBasis?.sourceRevisionNo}`}
                        draftScope={`revision-${id}-${reviseBasis?.sourceRevisionNo}`}
                        roles={reviseRoles}
                        priceBookId={activeBook?.id}
                        priceBookVersion={activeBook?.version}
                        priceBookHash={activeBook?.contentHash}
                        priceBookRules={activeRules}
                        initialItems={reviseConfig.mixedItems}
                        initialDiscount={100 - reviseConfig.manualDiscountPercent}
                        taxConfig={reviseTaxConfig}
                        onConfigChange={updateMixedRevision}
                        disabled={savingRevision || !canRevise || revisionRefreshBusy}
                        kpiSticky={false}
                        copilotOpen={reviseCopilot}
                        onCopilotOpenChange={setReviseCopilot}
                        quoteId={id}
                        assistantStage="revise"
                        assistantContext={assistantContext}
                        copilotHandoff={assistantHandoff}
                        onCopilotHandoffConsumed={() => setAssistantHandoff(null)}
                      />
                    ) : (
                      <>
                        <EstimatorPanel onApplyPhases={applyEstimatedPhases} availableRoles={activeRules?.laborRoles} calibratedBoost={retro.data?.calibratedBoost} disabled={savingRevision || !canRevise || revisionRefreshBusy} />
                        <ProjectConfigForm
                          rules={activeRules}
                          value={reviseConfig}
                          onChange={config => setReviseConfig(config as QuoteConfig)}
                          disabled={savingRevision || !canRevise || revisionRefreshBusy}
                        />
                      </>
                    )
                  ) : (
                    <QuoteConfigForm
                      rules={activeRules}
                      value={reviseConfig}
                      onChange={config => setReviseConfig(config as QuoteConfig)}
                      disabled={savingRevision || !canRevise || revisionRefreshBusy}
                    />
                  ))}
              </ReviseSection>

              <ReviseSection step="2" title="填写修订说明" hint="写清改了什么，方便客户与审计追溯">
                <Input
                  aria-label="修订说明"
                  value={reviseNote}
                  disabled={savingRevision || !canRevise || revisionRefreshBusy}
                  maxLength={400}
                  onChange={event => { if (!reviseInFlight.current) setReviseNote(event.target.value); }}
                  placeholder="例如：客户追加一个数据接入模块"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {["客户追加交付范围", "按客户预算调整", "补充硬件与培训", "修正工作量"].map(text => (
                    <button
                      key={text}
                      type="button"
                      disabled={savingRevision || !canRevise || revisionRefreshBusy}
                      onClick={() => { if (!reviseInFlight.current) setReviseNote(current => current || text); }}
                      className="rounded-full border border-zinc-200 px-2.5 py-1 text-[11px] text-zinc-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </ReviseSection>
            </div>

            {!mixedEditor && (
            <aside className="h-fit space-y-3 lg:sticky lg:top-0">
              <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
                <div className="flex items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50 px-4 py-2.5">
                  <p className="text-xs font-medium text-zinc-700">价格预览</p>
                  {revisePreview.isPending ? (
                    <span className="flex items-center gap-1 text-[10px] text-zinc-400"><Loader2 className="size-3 animate-spin" />重算中</span>
                  ) : (
                    <span className="text-[10px] text-zinc-400">实时重算</span>
                  )}
                </div>
                <div className="grid grid-cols-2 divide-x divide-zinc-100 border-b border-zinc-100">
                  <div className="px-4 py-3">
                    <p className="text-[10px] tracking-[0.08em] text-zinc-500">来源 v{reviseBasis?.sourceRevisionNo ?? 0}</p>
                    <p className="mt-1 text-sm font-medium tabular-nums text-zinc-400">
                      {formatQuoteMoney(reviseBasis?.sourceTotalCents ?? 0)}
                    </p>
                  </div>
                  <div className="px-4 py-3">
                    <p className="text-[10px] tracking-[0.08em] text-zinc-500">修改后 v{(reviseBasis?.expectedRevisionNo ?? latestRevisionNo) + 1}</p>
                    <p className="mt-1 text-lg font-semibold leading-tight tabular-nums text-zinc-900">
                      {revisePreview.data ? formatQuoteMoney(revisePreview.data.breakdown.totals.totalCents) : "—"}
                    </p>
                  </div>
                </div>
                {revisePreview.data && (
                  <div className={`flex items-center justify-between px-4 py-2 text-[11px] ${
                    revisePreview.data.breakdown.totals.totalCents > (reviseBasis?.sourceTotalCents ?? 0)
                      ? "bg-amber-50 text-amber-800"
                      : revisePreview.data.breakdown.totals.totalCents < (reviseBasis?.sourceTotalCents ?? 0)
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-zinc-50 text-zinc-500"
                  }`}>
                    <span>较来源版本</span>
                    <span className="font-medium tabular-nums">
                      {(() => {
                        const delta = revisePreview.data.breakdown.totals.totalCents - (reviseBasis?.sourceTotalCents ?? 0);
                        return `${delta > 0 ? "+" : ""}${formatQuoteMoney(delta)}`;
                      })()}
                    </span>
                  </div>
                )}
                <div className="max-h-[34vh] overflow-auto p-3">
                  {revisePreview.error ? (
                    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">价格预览暂时不可用：{revisePreview.error.message}。这不会影响当前版本，你的编辑内容已保留；可稍后重试预览，也可以直接保存为新版本后再核对金额。</p>
                  ) : revisePreview.data ? (
                    <RevisePreviewLines breakdown={revisePreview.data.breakdown} />
                  ) : (
                    <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-10 text-center text-sm text-zinc-500">调整左侧内容后，这里自动显示新金额</p>
                  )}
                </div>
              </div>
              <p className="text-[11px] leading-5 text-zinc-500">保存后报价单、导出文件与盖章页都会使用新金额，旧版本仍可随时打开。</p>
            </aside>
            )}
          </div>
          </fieldset>
          </div>

          {/* —— 保存状态公共区（三种编辑器共用）：冲突/预览/校验的原因都在按钮旁可见 —— */}
          {needsRevisionReview && <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
            <p>报价已更新，本次修订未保存，编辑内容和修订说明已保留。请刷新最新报价，重新核对金额与审批要求后再保存。</p>
            <Button variant="outline" size="sm" disabled={savingRevision || revisionRefreshBusy} onClick={refreshForRevision}>{revisionRefreshBusy ? "正在刷新" : "刷新最新报价"}</Button>
            {refreshedRevisionNo != null && <div className="space-y-2"><p>最新主版本为 v{refreshedRevisionNo}，当前编辑内容仍来自 v{reviseBasis?.sourceRevisionNo}；请核对最新版本与本次预览。</p><Button size="sm" disabled={!canRevise || revisionRefreshBusy || refreshedRevisionNo !== latestRevisionNo} onClick={() => { setReviseBasis(current => current ? { ...current, expectedRevisionNo: refreshedRevisionNo } : current); setReviseConflict(false); setRefreshedRevisionNo(null); revise.reset(); }}>已核对，基于 v{refreshedRevisionNo} 继续保存</Button></div>}
          </div>}
          {revisionRefreshError && <p role="alert" className="text-sm text-red-600">{revisionRefreshError}</p>}
          {!canRevise && reviseOpen && <p role="alert" className="text-sm text-amber-800">报价已成交、归档或你已无编辑权限，不能继续保存。编辑内容仍保留，可复制后另建报价。</p>}
          {revise.error && !needsRevisionReview && <p role="alert" className="text-sm text-red-600">暂未确认保存，编辑内容已保留：{operationErrorMessage(revise.error)}。可使用相同内容重试。</p>}
          {reviseOpen && mixedValid && preparedReviseConfig != null && !needsRevisionReview && revisePreview.error && !revisePreview.data && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>价格预览暂时不可用（{operationErrorMessage(revisePreview.error)}）。不影响保存：服务端保存时会重算并校验金额。</span>
              <Button variant="outline" size="sm" disabled={revisionRefreshBusy || savingRevision} onClick={() => { void refreshPriceBookForPreview(); }}>刷新价目表并重试预览</Button>
            </div>
          )}
          {revisePreview.isPending && !savingRevision && <p role="status" className="flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3 animate-spin" />金额重算中（不阻塞保存）</p>}
          {revisePreview.data?.approvalGate.costUnknown && <p className="text-xs text-amber-800">新版本成本待补全，保存后仍不能批准或导出；请先补齐价目表成本。</p>}
          {savingRevision && <p role="status" className="text-xs text-zinc-500">正在保存新版本，请稍候，保存期间不能修改或关闭。</p>}
          {canSave && !reviseDirty && <p className="text-xs text-zinc-400">尚未修改内容；直接保存也会生成新版本。</p>}

          <QuoteDialogFooter className="shrink-0 flex-col items-start gap-3 bg-white sm:flex-row sm:items-center">
            {mixedEditor && (
              <QuoteAssistantLauncher onClick={() => setReviseCopilot(true)} disabled={savingRevision || revisionRefreshBusy || !canRevise} className="sm:mr-auto" />
            )}
            <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:gap-3">
              <Button className="w-full sm:w-auto" variant="outline" disabled={savingRevision || revisionRefreshBusy} onClick={requestReviseClose}>
                取消
              </Button>
              <Button
                className="w-full sm:w-auto"
                disabled={!canSave}
                onClick={saveRevision}
              >
                {savingRevision && <Loader2 className="animate-spin" />}
                {canSave
                  ? `保存为 v${(reviseBasis?.expectedRevisionNo ?? latestRevisionNo) + 1}`
                  : "暂不能保存"}
              </Button>
            </div>
            {saveBlockReason && <p className="text-xs text-zinc-500">{saveBlockReason}</p>}
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>
      <Dialog open={duplicatePrompt} onOpenChange={open => { if (!open) setDuplicatePrompt(false); }}>
        <QuoteDialogContent className="max-w-md">
          <QuoteDialogHeader
            icon={Copy}
            title="复制这份报价？"
            description={`将基于报价 ${quote?.quoteNo} 当前版本 v${revision?.revisionNo ?? 0} 复制一份新报价（状态为草稿），原报价保持不变；复制后会跳转到新报价。`}
          />
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setDuplicatePrompt(false)}>取消</Button>
            <Button className="w-full sm:w-auto" onClick={() => { setDuplicatePrompt(false); void duplicateQuote(); }}>复制为新报价</Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>
      <Dialog open={contractPrompt !== null} onOpenChange={open => { if (!open) setContractPrompt(null); }}>
        <QuoteDialogContent className="max-w-md">
          <QuoteDialogHeader
            icon={FileSignature}
            title="生成服务销售合同"
            description={`将基于报价 ${quote?.quoteNo} 当前版本 v${revision?.revisionNo ?? 0} 生成一份新的服务销售合同，并跳转到合同页；不会改动报价本身。`}
          />
          {contractPrompt?.checking ? (
            <p className="text-xs text-zinc-500">正在检查这份报价是否已有合同…</p>
          ) : contractPrompt && contractPrompt.existing.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
              <p>这份报价已有 {contractPrompt.existing.length} 份服务销售合同：</p>
              <ul className="space-y-1">
                {contractPrompt.existing.map(item => (
                  <li key={item.id}>
                    <button type="button" onClick={() => { setContractPrompt(null); navigate(`/contracts/${item.id}`); }} className="font-mono underline underline-offset-4 hover:text-amber-950">
                      {item.contractNo}
                    </button>
                    <span className="ml-1">（{item.statusLabel}）</span>
                  </li>
                ))}
              </ul>
              <p>继续生成会再新建一份。</p>
            </div>
          ) : null}
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setContractPrompt(null)}>取消</Button>
            {contractPrompt && contractPrompt.existing.length > 0 && (
              <Button variant="outline" className="w-full sm:w-auto" onClick={() => { setContractPrompt(null); navigate(`/contracts/${contractPrompt.existing[0].id}`); }}>打开最新合同</Button>
            )}
            <Button className="w-full sm:w-auto" disabled={!canGenerateContract} onClick={() => { setContractPrompt(null); void createContractDraft(); }}>继续生成</Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>

      <QuoteConfirmDialog
        open={reviseCloseConfirm}
        onOpenChange={setReviseCloseConfirm}
        tone="danger"
        title="放弃本次修改？"
        description="有未保存的修改，关闭后本次编辑将丢失。"
        confirmLabel="确定关闭"
        cancelLabel="继续编辑"
        onConfirm={closeReviseNow}
      />

      {/* 报价参谋（详情页只读答疑）：识别到改单意图时关闭助手、打开修订弹窗并带上原话 */}
      <BuilderCopilot
        stage="detail"
        assistantScope={`quote-${id}`}
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        context={assistantContext}
        priceBookVersion={activeBook?.version ?? null}
        quoteId={id}
        reviewSummary={<QuoteReviewSummary key={`${id}:${latestRevisionNo}:${quote.updatedAt}`} quoteId={id} />}
        onEditHandoff={instruction => {
          // 只对可修订、且修订弹窗内挂有报价助手（mixed 明细）的报价做联动；否则保留答疑内容等用户处理权限
          if (!canRevise || !activeBook || !revision) return;
          setAssistantOpen(false);
          setAssistantHandoff(instruction);
          setReviseCopilot(true);
          openRevise();
        }}
      />
    </div>
  );
}

// —— 顶部操作按钮：主/次按钮样式统一（不再出现「复制」「基本信息」这种没边框的灰按钮，也不再换行掉行）——
// 图标统一 16px + 细描边，按钮 32px 高：图标不再比文字小一圈，红/白按钮视觉重量一致。
const ACTION_ICON_CLASS = "h-4 w-4 shrink-0";
const PRIMARY_ACTION_CLASS = "inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#d00018] px-3.5 text-xs font-semibold leading-4 text-white shadow-[0_1px_2px_rgba(208,0,24,0.24),inset_0_1px_0_rgba(255,255,255,0.14)] outline-none transition-all duration-150 hover:bg-[#b00014] hover:shadow-[0_2px_6px_rgba(208,0,24,0.28),inset_0_1px_0_rgba(255,255,255,0.14)] focus-visible:ring-2 focus-visible:ring-red-500/35 focus-visible:ring-offset-1 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_ACTION_CLASS = "inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-3.5 text-xs font-medium leading-4 text-zinc-700 shadow-[0_1px_2px_rgba(24,24,27,0.04)] outline-none transition-all duration-150 hover:border-zinc-300 hover:bg-zinc-50 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-zinc-400/35 focus-visible:ring-offset-1 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";

// —— 底部资料导航：版本、历史过程与内部测算——
// 与下方折叠行同属一张卡片；点「更多」展开版本/过程/内部测算资料。
function WorkflowStatusRow({ chips, drawerOpen, onToggleDrawer }: { chips: ReactNode; drawerOpen: boolean; onToggleDrawer: () => void }) {
  return (
    <div className="flex min-h-[42px] flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-xs text-zinc-600">
      {chips}
      <button
        type="button"
        onClick={onToggleDrawer}
        aria-expanded={drawerOpen}
        aria-controls="quote-drawer"
        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-800"
      >
        {drawerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        {drawerOpen ? "收起" : "更多"}
      </button>
    </div>
  );
}

/**
 * 底部工作流卡片里的折叠行：左侧语义图标 + 标题/说明，右侧「展开 ▾」。
 * 标准化掉 <details> 默认的黑色实心三角（.quote-flow 已 list-none）；箭头展开时翻转，文案切换为收起。
 */
function FlowSummary({ icon, title, hint, actions }: { icon: ReactNode; title: string; hint?: string; actions?: ReactNode }) {
  return (
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-sm text-zinc-700 transition-colors hover:bg-zinc-50">
      {icon}
      <span className="font-medium text-zinc-800">{title}</span>
      {hint && <span className="text-xs text-zinc-500">{hint}</span>}
      {actions}
      <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-500">
        <span className="quote-flow-label-closed">展开</span>
        <span className="quote-flow-label-open">收起</span>
        <ChevronDown className="quote-flow-chevron h-3.5 w-3.5" />
      </span>
    </summary>
  );
}

function writeRequestId(cache: Map<string, string>, payload: unknown, operation: "revise" | "duplicate") {
  const signature = stableStringify(payload);
  let requestId = cache.get(signature);
  if (!requestId) {
    requestId = `${operation}:${createBusinessId()}`;
    cache.set(signature, requestId);
  }
  return requestId;
}

function isConflictError(error: unknown): boolean {
  const failure = error as { data?: { code?: string }; shape?: { data?: { code?: string } } } | null;
  return failure?.data?.code === "CONFLICT" || failure?.shape?.data?.code === "CONFLICT";
}

function operationErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : (error as { message?: string } | null)?.message;
  if (!message || /failed to fetch|network|unexpected end|failed to execute.*json/i.test(message)) return "连接暂时中断，请稍后重试";
  return message;
}

function RevisePreviewLines({ breakdown }: { breakdown: QuoteBreakdown }) {
  const lines = clientQuoteLines(breakdown, "value_pack").filter(line => !line.informational);
  return (
    <div className="divide-y divide-zinc-100">
      {lines.map(line => (
        <div key={line.key} className="flex items-start justify-between gap-3 py-2">
          <div className="min-w-0">
            <p className="break-words text-[12px] font-medium leading-5 text-zinc-800">{line.label}</p>
            <p className="mt-0.5 text-[10px] text-zinc-500">{line.workload}</p>
          </div>
          <p className={cn("shrink-0 text-[12px] tabular-nums", line.amountCents < 0 ? "text-emerald-700" : "text-zinc-900")}>
            {formatQuoteMoney(line.amountCents)}
          </p>
        </div>
      ))}
    </div>
  );
}

function ReviseSection({ step, title, hint, children }: { step: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="flex size-5 items-center justify-center rounded-full bg-[#d00018] text-[10px] font-semibold text-white">{step}</span>
        <h3 className="text-sm font-semibold text-zinc-900">{title}</h3>
        {hint && <span className="text-[11px] text-zinc-500">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function EventMetadata({ metadata }: { metadata: Record<string, unknown> | null }) {
  if (!metadata) return null;
  const note = typeof metadata.note === "string" ? metadata.note : null;
  const changeNote = typeof metadata.changeNote === "string" ? metadata.changeNote : null;
  const delta = typeof metadata.deltaCents === "number" ? metadata.deltaCents : null;
  const from = typeof metadata.fromRevision === "number" ? metadata.fromRevision : null;
  const to = typeof metadata.toRevision === "number" ? metadata.toRevision : null;
  if (!note && !changeNote && delta == null && from == null) return null;
  return (
    <p className="mt-1 text-[11px] text-zinc-500">
      {from != null && to != null && `v${from} → v${to} `}
      {delta != null && `金额变化 ${delta > 0 ? "+" : ""}${(delta / 100).toFixed(2)} 元 `}
      {note && `备注：${note} `}
      {changeNote && `说明：${changeNote}`}
    </p>
  );
}
