import { pricingAdvice } from "@contracts/pricingAdvice";
import { createBusinessId } from "@/lib/businessId";
import { QuoteDetailTabs } from "@/components/quote/QuoteDetailTabs";
import { useTabPanel } from "@/components/quote/useTabPanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Undo2 } from "lucide-react";
import {
  BUNDLES,
  BUILDER_CATALOG_CATEGORY_LABEL,
  BUILDER_UNIT_LABEL,
  DEFAULT_TAX_CONFIG,
  MAX_BUILDER_ITEMS,
  TAX_CATEGORY_META,
  applyCopilotActions,
  builderItemsToProjectConfig,
  computeBuilderQuote,
  instantiateBundle,
  instantiateCatalogEntry,
  isMoneyBasedItem,
  itemEffortDays,
  reverseDiscountPct,
  type BuilderCatalogCategory,
  type BuilderItem,
  type BuilderRole,
  type BuilderTaxConfig,
  type CopilotAction,
  type FdeAssistantContext,
  type OptimizePlan,
  type ProjectQuoteConfigLike,
} from "@contracts/builder";
import { computeQuote, QuoteConfigSchema, stableStringify, type PriceBookCatalogEntry, type PriceBookRules } from "@contracts/quote";
import { buildBuilderSchedule } from "@contracts/builderSchedule";
import type { BuilderEstimateResult } from "@contracts/quoteBuilderEstimate";
import { useQuoteBuilder } from "@/hooks/useQuoteBuilder";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { useQuoteInputDraft } from "@/hooks/useQuoteInputDraft";
import { BuilderDraftSchema } from "@/lib/quoteDraft";
import { QuoteAiTaskStatus } from "@/components/quote/QuoteAiTaskStatus";
import { Button } from "@/components/ui/button";
import { QuoteAssistantLauncher } from "@/components/quote/QuoteAssistantLauncher";
import { BuilderCopilot } from "@/components/quote/BuilderCopilot";
import { QuoteKpiStrip } from "@/components/quote/QuoteKpiStrip";
import { QuoteAdviceSection } from "@/components/quote/QuoteAdviceSection";
import { BuilderSchedule } from "@/components/quote/BuilderSchedule";
import { BuilderItemsEditor } from "@/components/quote/BuilderItemsEditor";
import { QuoteMarginBar } from "@/components/quote/QuoteMarginBar";
import { QuoteRequirementInput } from "@/components/quote/QuoteRequirementInput";
import { EstimateQuestionsPanel } from "@/components/quote/EstimateQuestionsPanel";
import { WorkBlockLibrary } from "@/components/quote/WorkBlockLibrary";
import { AddIconButton, AssembleButton, GhostAddButton } from "@/components/quote/AddButtons";
import { BundleGlyph, QuickStackGlyph } from "@/components/quote/QuickBundleArtwork";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";
import { QuoteContextFooter } from "@/components/quote/QuoteContextCard";
import type { BuilderDraft, RequirementDraft } from "@/lib/quoteDraft";

type Props = {
  draftScope?: string;
  roles: BuilderRole[];
  /** 四大类全口径价目表：报价页可直接点选插入 */
  catalog?: PriceBookCatalogEntry[];
  priceBookId?: number;
  priceBookVersion?: number;
  priceBookHash?: string;
  priceBookRules?: PriceBookRules;
  taxConfig?: BuilderTaxConfig;
  onSendToQuote?: (items: BuilderItem[], discountPct: number, estimateId?: string) => void;
  onAiTitle?: (title: string) => void;
  onStageChange?: (stage: "requirements" | "review") => void;
  initialItems?: BuilderItem[];
  initialDiscount?: number;
  initialDraft?: BuilderDraft;
  onDraftChange?: (draft: BuilderDraft) => void;
  onConfigChange?: (config: ProjectQuoteConfigLike | null) => void;
  disabled?: boolean;
  /** LANE-A：价目基线一行（原先单独的灰色参数长条）由页面传入，并入需求卡底部。 */
  baseline?: { bookName: string; version: number; roleCount: number; catalogCount: number; taxSummary: string; floorSummary: string; onOpenPriceBook?: () => void };
  /** 从「FDE 助手」直达时，进入面板即打开报价助手对话。 */
  initialCopilotOpen?: boolean;
  copilotOpen?: boolean;
  onCopilotOpenChange?: (open: boolean) => void;
  /** 报价参谋场景：新建工作台传 builder；修改报价弹窗传 revise。 */
  assistantStage?: "builder" | "revise";
  /** 详情页带来的 grounded 上下文（修订弹窗里透传给助手）。 */
  assistantContext?: FdeAssistantContext;
  /** 详情页助手识别到改单意图后带过来的指令（一次性自动执行）。 */
  copilotHandoff?: string | null;
  onCopilotHandoffConsumed?: () => void;
  /** KPI 四卡是否吸顶；弹窗内滚动场景（修改报价）传 false，避免遮挡明细。 */
  kpiSticky?: boolean;
  /** 来源报价（修订/详情场景）：用于审计上下文与引用。 */
  quoteId?: number;
};

function newItem(roleId: string): BuilderItem {
  return {
    id: `item-${createBusinessId()}`,
    kind: "custom", name: "新增服务", note: "", roleId,
    taxCategory: "service_6", days: 1, factor: 1,
    headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null,
  };
}

const CATALOG_GROUPS: BuilderCatalogCategory[] = ["labor", "hardware", "cloud", "software_expense"];
/** LANE-B：抽屉里的四个分类 Tab 短名（长 label/hint 仍在 BUILDER_CATALOG_CATEGORY_LABEL 里）。 */
const CATALOG_TAB_LABEL: Record<BuilderCatalogCategory, string> = {
  labor: "人力与专家",
  hardware: "算力硬件",
  cloud: "云与 Token",
  software_expense: "软件与差旅",
};

/** 需求输入与报价共用同一份明细，AI 生成后即可编辑和保存。 */
export function BuilderPanel({ roles, priceBookId, priceBookVersion, priceBookHash, priceBookRules, catalog = [], taxConfig = DEFAULT_TAX_CONFIG, onSendToQuote, onAiTitle, onStageChange, initialItems = [], initialDiscount = 100, initialDraft, onDraftChange, onConfigChange, disabled = false, baseline, kpiSticky = true, draftScope = "new", initialCopilotOpen = false, copilotOpen: controlledCopilotOpen, onCopilotOpenChange, assistantStage = "builder", assistantContext, copilotHandoff = null, onCopilotHandoffConsumed, quoteId }: Props) {
  const [localDraft, setLocalDraft] = useQuoteInputDraft<BuilderDraft>(`builder:${draftScope}:${priceBookHash ?? priceBookId}`, initialDraft ?? { items: initialItems, discountPct: initialDiscount, generatedItemIds: [], estimate: null, requirement: { text: "", materials: [], completed: false } }, value => BuilderDraftSchema.safeParse(value).success);
  const effectiveDraft = initialDraft ?? localDraft;
  const defaultRoleId = roles[0]?.id ?? "";
  const builder = useQuoteBuilder(effectiveDraft?.items ?? initialItems, effectiveDraft?.discountPct ?? initialDiscount);
  const { items, discountPct } = builder;
  const [latestEstimate, setEstimateResult] = useState<BuilderEstimateResult | null>(effectiveDraft?.estimate ?? null);
  const [requirementDraft, setRequirementDraft] = useState<RequirementDraft>(effectiveDraft?.requirement ?? { text: "", materials: [], completed: false });
  const [aiBusy, setAiBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const detailTab = useTabPanel("schedule", "quote-detail-tabs");
  const [scheduleStaffing, setScheduleStaffing] = useState<Record<string, number>>({});
  const [aiStatus, setAiStatus] = useState("");
  const [localCopilotOpen, setLocalCopilotOpen] = useState(Boolean(initialCopilotOpen));
  const copilotOpen = controlledCopilotOpen ?? localCopilotOpen;
  const setCopilotOpen = onCopilotOpenChange ?? setLocalCopilotOpen;
  const [plans, setPlans] = useState<OptimizePlan[] | null>(null);
  const [plansNote, setPlansNote] = useState("");
  const [plansFor, setPlansFor] = useState("");
  const [selectedCatalogKeys, setSelectedCatalogKeys] = useState<Set<string>>(() => new Set());
  /** LANE-B：标准价目表抽屉当前分类（默认人力与专家）。 */
  const [catalogTab, setCatalogTab] = useState<BuilderCatalogCategory>("labor");
  const basis = stableStringify({ items, discountPct, roles, taxConfig });
  const currentBasis = useRef(basis);
  const detailsHeading = useRef<HTMLDivElement>(null);
  const [generatedItemIds, setGeneratedItemIds] = useState<Set<string>>(() => new Set(effectiveDraft?.generatedItemIds));
  useEffect(() => { currentBasis.current = basis; }, [basis]);
  useEffect(() => {
    const snapshot = { items, discountPct, generatedItemIds: items.filter(item => generatedItemIds.has(item.id)).map(item => item.id), estimate: latestEstimate, requirement: requirementDraft };
    if (onDraftChange) onDraftChange(snapshot); else setLocalDraft(snapshot);
  }, [items, discountPct, generatedItemIds, latestEstimate, requirementDraft, onDraftChange, setLocalDraft]);
  const optimize = useQuoteAiTask("optimize", {
    accept: input => stableStringify({ items: input.items, discountPct: input.discountPct, roles: input.roles, taxConfig: input.taxConfig }) === currentBasis.current,
    onPartial: result => { setPlans(result.plans); setPlansFor(currentBasis.current); setPlansNote(""); },
    onSuccess: (result, _input, restored) => { if (restored) { setPlans(result.plans); setPlansFor(currentBasis.current); setPlansNote(result.note ?? ""); } },
  });
  const estimateId = latestEstimate && items.some(item => latestEstimate.items.some(estimated => estimated.id === item.id)) ? latestEstimate.estimateId : undefined;

  const prepared = useMemo(() => {
    if (!items.length) return { config: null, error: "" };
    try {
      const config = { ...builderItemsToProjectConfig(items, discountPct, taxConfig), ...(estimateId ? { estimateId } : {}) };
      const parsed = QuoteConfigSchema.safeParse(config);
      if (!parsed.success) return { config: null, error: parsed.error.issues[0]?.message ?? "请检查报价明细" };
      const missing = items.find(item => itemEffortDays(item, taxConfig) > 0 && !roles.some(role => role.id === item.roleId));
      if (missing) return { config: null, error: `请为「${missing.name}」选择负责角色。` };
      const emptyEffort = items.find(item => !isMoneyBasedItem(item) && itemEffortDays(item, taxConfig) <= 0);
      if (emptyEffort) return { config: null, error: `请补充「${emptyEffort.name}」的工作量，或删除不需要的条目。` };
      const unpricedLine = items.find(item => isMoneyBasedItem(item) && item.priceOverride == null && item.unitPrice == null && item.extraCost <= 0);
      if (unpricedLine) return { config: null, error: `请补充「${unpricedLine.name}」的采购金额或对外单价，或先从本次报价中删除。` };
      if (priceBookRules) computeQuote(parsed.data, priceBookRules, priceBookVersion ?? 1);
      return { config, error: "" };
    } catch (error) {
      const issues = (error as { issues?: Array<{ message: string }> }).issues;
      return { config: null, error: issues?.[0]?.message ?? (error instanceof Error ? error.message : "请检查报价明细") };
    }
  }, [items, discountPct, taxConfig, roles, estimateId, priceBookRules, priceBookVersion]);
  const pricing = useMemo(() => {
    try { return { summary: computeBuilderQuote(items, roles, discountPct, taxConfig), error: "" }; }
    catch (error) { return { summary: computeBuilderQuote([], roles, discountPct, taxConfig), error: error instanceof Error ? error.message : "金额无法计算" }; }
  }, [items, roles, discountPct, taxConfig]);
  const { summary } = pricing;
  const schedule = useMemo(() => buildBuilderSchedule(items, roles, taxConfig, 1, scheduleStaffing), [items, roles, taxConfig, scheduleStaffing]);
  useEffect(() => { onConfigChange?.(pricing.error ? null : prepared.config); }, [onConfigChange, prepared.config, pricing.error]);
  const effortDays = Math.round(summary.lines.reduce((total, line) => total + line.effortDays, 0) * 100) / 100;
  const hasItems = items.length > 0;
  useEffect(() => { onStageChange?.(hasItems ? "review" : "requirements"); }, [hasItems, onStageChange]);
  const estimateResult = latestEstimate && items.some(item => latestEstimate.items.some(estimated => estimated.id === item.id)) ? latestEstimate : null;
  const editingDisabled = disabled || aiBusy;

  const priceAdvice = pricingAdvice(summary, taxConfig.marginFloorPct);
  /** 助手问答的实时口径：把当前明细确定性算出的价/成本/毛利/红线一并带上，避免模型只能说「成本待补全」。 */
  const copilotContext = useMemo<FdeAssistantContext>(() => ({
    ...assistantContext,
    totalCents: summary.totals.totalCents,
    subtotalCents: summary.totals.revenueCents,
    taxCents: summary.totals.taxCents,
    discountCents: summary.totals.discountCents,
    marginCents: summary.totals.grossProfitCents,
    marginPercent: summary.marginPct,
    costUnknown: summary.missingCostRates,
    belowRedline: summary.belowFloor,
    redlineBreaches: summary.redlineBreaches.map(breach => breach.bucket),
    softwareFloorPct: summary.serviceFloorPct,
    hardwareFloorPct: summary.hardwareFloorPct,
  }), [summary, assistantContext]);

  function receiveEstimate(result: BuilderEstimateResult) {
    if (disabled) throw new Error("当前报价正在保存，请稍后重试。");
    if (result.priceBookId !== priceBookId || (priceBookHash && result.priceBookHash !== priceBookHash)) throw new Error("公司价目表已更新，请重新估算。");
    const previousIds = generatedItemIds;
    const firstPrevious = items.findIndex(item => previousIds.has(item.id));
    const nextItems = firstPrevious < 0 ? [...items, ...result.items] : items.flatMap((item, index) => index === firstPrevious ? result.items : previousIds.has(item.id) ? [] : [item]);
    if (nextItems.length > MAX_BUILDER_ITEMS) throw new Error(`加入后会超过 ${MAX_BUILDER_ITEMS} 项，请先删除不需要的明细。`);
    setGeneratedItemIds(previous => new Set([...previous, ...result.items.map(item => item.id)]));
    builder.applyPlan(nextItems, discountPct, firstPrevious < 0 ? "AI 估算工作量" : "更新 AI 估算");
    setEstimateResult(result);
    setAiStatus("");
    setPlans(null);
    onAiTitle?.(result.title);
    requestAnimationFrame(() => {
      detailsHeading.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      detailsHeading.current?.focus({ preventScroll: true });
    });
  }

  /** 客户预算反推：能折就写入折扣并返回空串，折不到返回提示文案（保留用户输入）。 */
  function reverseBudgetToDiscount(budgetTotal: number): string {
    const pct = reverseDiscountPct(items, roles, budgetTotal, taxConfig);
    if (pct === null) return "当前明细无法折到这个预算，请调整预算或本项固定折扣。";
    builder.setDiscount(pct, `按预算调整应付比例 ${pct}%`);
    return "";
  }

  async function requestOptimize(budgetTotal: number | null) {
    const requestedBasis = basis;
    setPlans(null); setPlansNote(""); setAiStatus("");
    const budget = budgetTotal !== null && Number.isFinite(budgetTotal) && budgetTotal >= 0 ? budgetTotal : null;
    try {
      const result = await optimize.mutateAsync({ items, roles, discountPct, taxConfig, budgetTotal: budget, ...(quoteId ? { quoteId } : {}) });
      if (requestedBasis !== currentBasis.current) { setAiStatus("明细刚刚有变化，请重新调价。"); return; }
      setPlans(result.plans); setPlansFor(requestedBasis); setPlansNote(result.note ?? "");
    } catch (error) { setAiStatus(error instanceof Error ? error.message : "暂时无法生成调价方案。"); }
  }

  function addBundle(bundleKey: string) {
    const additions = instantiateBundle(bundleKey, defaultRoleId);
    if (items.length + additions.length > MAX_BUILDER_ITEMS) { setAiStatus(`最多可添加 ${MAX_BUILDER_ITEMS} 项，请先删除不需要的明细。`); return; }
    builder.addItems(additions, `加入组合：${BUNDLES[bundleKey]?.label ?? bundleKey}`);
  }

  function toggleCatalogEntry(key: string) {
    setSelectedCatalogKeys(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  /** 一键插入勾选的价目表条目：税目、单价、成本、单位全部从价目表带出，插入后仍可改数量与单价。 */
  function assembleCatalogEntries(entries: PriceBookCatalogEntry[]) {
    if (!entries.length) return;
    const additions = entries.map(entry => instantiateCatalogEntry(entry, defaultRoleId, taxConfig));
    if (items.length + additions.length > MAX_BUILDER_ITEMS) { setAiStatus(`最多可添加 ${MAX_BUILDER_ITEMS} 项，请先删除不需要的明细。`); return; }
    builder.addItems(additions, `从标准价目表插入 ${additions.length} 项`);
    setSelectedCatalogKeys(new Set());
  }

  function insertSelectedCatalogEntries() {
    assembleCatalogEntries(catalog.filter(entry => selectedCatalogKeys.has(entry.key)));
  }

  function assembleWorkBlocks(additions: BuilderItem[]) {
    if (items.length + additions.length > MAX_BUILDER_ITEMS) { setAiStatus(`最多可添加 ${MAX_BUILDER_ITEMS} 项，请先删除不需要的明细。`); return; }
    builder.addItems(additions, "加入常用服务");
  }

  function applyPlan(plan: OptimizePlan) {
    if (editingDisabled || plansFor !== currentBasis.current) return;
    builder.applyPlan(plan.items, plan.discountPct ?? discountPct, `应用方案 ${plan.key}：${plan.title}`);
    setPlans(null);
  }

  function applyCopilot(actions: CopilotAction[], requestedBasis: string) {
    if (editingDisabled || requestedBasis !== currentBasis.current) { setAiStatus("明细刚刚有变化，请重新发送修改要求。"); return; }
    const result = applyCopilotActions(items, discountPct, actions);
    builder.applyPlan(result.items, result.discountPct, "AI 助手修改");
  }

  return (
    <div className="min-w-0 space-y-4">
      <QuoteAiTaskStatus task={optimize} />
      {/* LANE-A:shell start —— 顶部：需求卡（含计价基线/估算结论合并行）+ KPI 四卡吸顶 */}
      {priceBookId != null && (
        <QuoteRequirementInput priceBookId={priceBookId} priceBookHash={priceBookHash} hasItems={hasItems} replacesEstimate={items.some(item => generatedItemIds.has(item.id))} initialDraft={effectiveDraft?.requirement} onDraftChange={setRequirementDraft} disabled={disabled} onEstimated={receiveEstimate} onBusyChange={setAiBusy}
          footer={
            <QuoteContextFooter
              baseline={baseline}
              headingRef={detailsHeading}
              estimate={estimateResult ? { title: estimateResult.title, summary: estimateResult.summary, questionCount: estimateResult.questions.length, onOpenQuestions: () => detailTab.select("confirm") } : null}
            />
          }
        />
      )}
      {hasItems && <QuoteKpiStrip summary={summary} discountPct={discountPct} effortDays={effortDays} itemCount={items.length} floorPct={taxConfig.marginFloorPct} hardwareFloorPct={taxConfig.hardwareMarginFloorPct} sticky={kpiSticky} />}
      {/* LANE-A:shell end */}

      {/* LANE-B:catalog start —— 标准价目表抽屉：默认收起只占一行，Tab 横切四类，每类 3 列等高网格 */}
      {catalog.length > 0 && (
        <section aria-label="从标准价目表添加" className="overflow-hidden rounded-2xl border border-zinc-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900">从标准价目表添加<span className="ml-1.5 text-xs font-normal text-zinc-500">共 {catalog.length} 条</span></h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedCatalogKeys.size > 0 && <AssembleButton count={selectedCatalogKeys.size} onClick={insertSelectedCatalogEntries} label="把勾选的价目加入报价单" />}
              <Button variant="outline" size="sm" aria-expanded={manualOpen} aria-controls="lane-b-catalog-panel" onClick={() => setManualOpen(value => !value)} className="h-8 shrink-0">
                {manualOpen ? "收起价目表" : "展开价目表"}<ChevronDown className={cn("size-3.5 transition-transform", manualOpen && "rotate-180")} />
              </Button>
            </div>
          </div>
          {manualOpen && (
            <div id="lane-b-catalog-panel" className="border-t border-zinc-100 p-3 sm:p-4">
              <div role="group" aria-label="标准价目表分类" className="flex flex-wrap items-center gap-1.5">
                {CATALOG_GROUPS.map(category => {
                  const count = catalog.filter(entry => entry.category === category).length;
                  const active = catalogTab === category;
                  return (
                    <button key={category} type="button" aria-pressed={active} disabled={count === 0} onClick={() => setCatalogTab(category)} className={cn("rounded-lg px-2.5 py-1.5 text-xs transition-colors motion-reduce:transition-none disabled:opacity-40", active ? "bg-zinc-900 font-medium text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200")}>
                      {CATALOG_TAB_LABEL[category]} ({count})
                    </button>
                  );
                })}
                <span className="ml-0.5 text-[10px] leading-4 text-zinc-400">{BUILDER_CATALOG_CATEGORY_LABEL[catalogTab].hint}</span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2.5">
                {catalog.filter(entry => entry.category === catalogTab).map(entry => {
                  const selected = selectedCatalogKeys.has(entry.key);
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      aria-pressed={selected}
                      aria-label={`勾选价目 ${entry.name}`}
                      disabled={editingDisabled}
                      onClick={() => toggleCatalogEntry(entry.key)}
                      className={cn(
                        "flex h-full min-h-[4.25rem] w-full flex-col items-start justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-colors motion-reduce:transition-none disabled:opacity-50",
                        selected ? "border-red-300 bg-red-50/70" : "border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50"
                      )}
                    >
                      <span className="flex w-full items-start gap-1.5">
                        <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border text-[10px] font-semibold", selected ? "border-red-600 bg-red-600 text-white" : "border-zinc-300 text-transparent")} aria-hidden>✓</span>
                        <span className="line-clamp-2 min-w-0 flex-1 text-xs font-medium leading-4 text-zinc-800">{entry.name}</span>
                      </span>
                      <span className="block w-full truncate pl-5 text-[10px] tabular-nums text-zinc-500">{formatCents(entry.listPrice * 100)}<span className="hidden sm:inline"> {BUILDER_UNIT_LABEL[entry.unit].label}</span> · {TAX_CATEGORY_META[entry.taxCategory].shortLabel}</span>
                    </button>
                  );
                })}
              </div>
              {/* 常用服务快捷模板：语义 SVG + 悬浮微动效；与「手动添加」同尺寸同栅格 */}
              <div className="mt-3 border-t border-zinc-100 pt-3" data-quick-services>
                <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-zinc-600">
                    <QuickStackGlyph className="size-4 text-red-600" />
                    常用服务
                  </span>
                  <span className="text-[10px] leading-4 text-zinc-400">一键插入整套交付明细，插入后仍可改数量与人天</span>
                  <span aria-hidden className="ml-1 hidden h-px flex-1 bg-gradient-to-r from-zinc-200/80 via-zinc-200/50 to-transparent sm:block" />
                </div>
                <div className="quote-quick-stagger grid gap-2 sm:grid-cols-2 xl:grid-cols-[repeat(3,minmax(0,1fr))_minmax(11rem,0.72fr)]">
                  {Object.values(BUNDLES).map(bundle => (
                    <AddIconButton
                      key={bundle.key}
                      label={bundle.label}
                      hint={`${bundle.items.length} 项交付明细`}
                      icon={<BundleGlyph variant={bundle.key} className="size-6" />}
                      onClick={() => addBundle(bundle.key)}
                    />
                  ))}
                  <GhostAddButton label="手动添加一项" hint="从空白条目开始逐项填写" onClick={() => builder.addItem(newItem(defaultRoleId))} disabled={items.length >= MAX_BUILDER_ITEMS} />
                </div>
              </div>
              <div className="mt-2">
                <WorkBlockLibrary onAssemble={assembleWorkBlocks} defaultRoleId={defaultRoleId} />
              </div>
            </div>
          )}
        </section>
      )}
      {/* LANE-B:catalog end */}

      {!hasItems && (
        <div className="text-center">
          <button type="button" disabled={editingDisabled} onClick={() => setManualOpen(value => !value)} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40">
            已经知道工作量？手动添加<ChevronDown className={cn("size-3.5 transition-transform", manualOpen && "rotate-180")} />
          </button>
        </div>
      )}

      <fieldset disabled={editingDisabled} className="min-w-0 space-y-5">
        {aiStatus && <p role="status" className="rounded-xl bg-zinc-50 px-4 py-3 text-sm leading-6 text-zinc-700">{aiStatus}</p>}

        {hasItems && (
          <>
            {/* LANE-A:shell —— 原先独立的绿色「估算结论卡」已并入上方需求卡底部；待确认清单随结论同卡显示 */}
            <BuilderItemsEditor summary={summary} roles={roles} taxConfig={taxConfig} onUpdate={builder.updateItem} onAdd={() => builder.addItem(newItem(defaultRoleId))} onRemove={builder.removeItem} onDuplicate={builder.duplicateItem} onMove={builder.moveItem} />

            {/* LANE-D:bar start */}
            <QuoteMarginBar
              discountPct={discountPct}
              disabled={editingDisabled}
              busy={optimize.isPending}
              canOptimize={!pricing.error}
              plans={plans && plansFor === basis ? plans : null}
              note={plans && plansFor === basis ? plansNote : ""}
              onDiscountChange={pct => builder.setDiscount(pct, `整单应付比例 ${pct}%`)}
              onReverseBudget={reverseBudgetToDiscount}
              onOptimize={budgetTotal => void requestOptimize(budgetTotal)}
              onApplyPlan={applyPlan}
            />
            {/* LANE-D:bar end */}

            {/* LANE-A:errors —— 红白灰主题：告警统一红系描边，不再用琥珀色 */}
            {(prepared.error || pricing.error) && <p role="alert" className="rounded-xl border border-red-200/70 bg-red-50 px-4 py-3 text-sm leading-6 text-red-700">{pricing.error || prepared.error}</p>}

            <QuoteDetailTabs tab={detailTab} questions={estimateResult?.questions ?? []} assumptions={estimateResult?.assumptions ?? []} evidence={estimateResult ? estimateResult.evidence : []}>
              {(active: string) => active === "schedule" ? (
              <BuilderSchedule plan={schedule} disabled={editingDisabled} hasStaffingChanges={Object.keys(scheduleStaffing).length > 0}
                onStaffingChange={(itemId, people) => setScheduleStaffing(current => ({ ...current, [itemId]: people }))}
                onReset={() => setScheduleStaffing({})} />
              ) : active === "confirm" && estimateResult ? (
              <div className="space-y-4">
                {estimateResult.questions.length > 0 && (
                  <EstimateQuestionsPanel
                    questions={estimateResult.questions}
                    quoteLabel={{ quoteNo: "", title: estimateResult.title, issuedOn: new Date().toLocaleDateString("zh-CN") }}
                    disabled={editingDisabled}
                    onBackfillRequirement={appendix => {
                      setRequirementDraft(current => ({ ...current, text: [current.text, appendix].filter(Boolean).join("\n\n").slice(0, 8000) }));
                      setManualOpen(false);
                    }}
                  />
                )}
                {estimateResult.calibration && (
                  <div aria-label="本次估算参考" className="rounded-xl border border-zinc-200/80 bg-white/80 px-3 py-2.5 text-xs leading-6 text-zinc-600">
                    <p>{estimateResult.calibration.status === "applied" ? `参考 ${estimateResult.calibration.independentQuotes} 个同类项目：工作量由 ${estimateResult.calibration.uncalibratedDays} 人天调整为 ${estimateResult.calibration.adjustedDays} 人天。` : "同类项目经验尚未用于调整本次人天。"}</p>
                    <p className="text-zinc-500">{estimateResult.calibration.reason}</p>
                    {estimateResult.memoryReferences.length > 0 && <details className="mt-1"><summary className="w-fit cursor-pointer text-red-700">已参考 {estimateResult.memoryReferences.length} 条团队经验</summary><ul className="mt-2 space-y-2">{estimateResult.memoryReferences.map(memory => <li key={memory.id} className="rounded-lg bg-zinc-50 px-3 py-2"><a className="font-medium text-red-700 hover:underline" href={`#/quotes/${memory.quoteId}`}>{memory.quoteNo} · {memory.customerName}</a><p className="whitespace-pre-wrap break-words">{memory.content}</p></li>)}</ul></details>}
                  </div>
                )}
                {(estimateResult.assumptions.length > 0 || estimateResult.evidence.length > 0) && (
                  <div className="space-y-3 text-xs leading-6 text-zinc-600">
                    {estimateResult.assumptions.length > 0 && (
                      <section aria-label="本次估算的假设" className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white">
                        <div className="flex items-center justify-between gap-2 border-b border-zinc-100 px-4 py-2.5">
                          <p className="text-xs font-medium text-zinc-700">本次估算的假设</p>
                          <span className="text-[11px] tabular-nums text-zinc-400">{estimateResult.assumptions.length} 条</span>
                        </div>
                        <ol className="divide-y divide-zinc-100">
                          {estimateResult.assumptions.map((assumption, index) => (
                            <li key={index} className="flex items-start gap-2.5 px-4 py-2.5">
                              <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-[10px] font-semibold tabular-nums text-zinc-700">{index + 1}</span>
                              <span className="min-w-0 flex-1 text-[12px] leading-5 text-zinc-600">{assumption}</span>
                            </li>
                          ))}
                        </ol>
                      </section>
                    )}
                    {estimateResult.evidence.length > 0 && (
                      <div>
                        <p className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">客户原文依据</p>
                        <ul className="space-y-2">{estimateResult.evidence.map((evidence, index) => <li key={index} className="rounded-lg bg-zinc-50 px-3 py-2"><span className="text-zinc-500">{estimateResult.items.find(item => item.id === evidence.itemId)?.name}：</span>{evidence.quote}</li>)}</ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
              ) : active === "advice" ? (
              <QuoteAdviceSection summary={summary} taxConfig={taxConfig} advice={priceAdvice} quoteId={quoteId} />
              ) : null}
            </QuoteDetailTabs>
          </>
        )}

        {/* LANE-B:catalog end —— 常用服务、手动添加与常用服务库已并入上方抽屉，底部不再有重复入口 */}

        {!hasItems && builder.canUndo && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-5 py-3">
            <p className="text-sm text-zinc-500">明细已清空，可以撤销恢复。</p>
            <Button variant="ghost" size="sm" onClick={builder.undo}><Undo2 className="size-4" />撤销上一步</Button>
          </div>
        )}

      </fieldset>
      {hasItems && (
        /* LANE-D:footer start */
        <div className={cn("flex flex-wrap items-center justify-end gap-2", assistantStage === "revise" ? "px-1 py-1" : "sticky bottom-3 z-20 rounded-2xl border border-zinc-200 bg-white/95 px-4 py-2.5 shadow-[0_8px_30px_-16px_rgba(0,0,0,0.22)] backdrop-blur sm:px-5")}>
          {assistantStage === "builder" && <QuoteAssistantLauncher onClick={() => setCopilotOpen(true)} disabled={editingDisabled} className="mr-auto" />}
          <Button variant="ghost" size="sm" onClick={builder.undo} disabled={editingDisabled || !builder.canUndo} title={builder.undoLabel ? `撤销上一步：${builder.undoLabel}` : "暂无可撤销操作"}><Undo2 className="size-4" />撤销上一步{builder.undoCount > 1 ? `（${builder.undoCount}）` : ""}</Button>
          {onSendToQuote && <Button className="h-10 w-full rounded-lg bg-red-600 px-5 text-white hover:bg-red-700 sm:w-auto" onClick={() => estimateId ? onSendToQuote(items, discountPct, estimateId) : onSendToQuote(items, discountPct)} disabled={editingDisabled || !prepared.config || !!pricing.error}>保存并预览报价单<ArrowRight className="size-4" /></Button>}
        </div>
        /* LANE-D:footer end */
      )}
      <BuilderCopilot open={copilotOpen} onClose={() => setCopilotOpen(false)} stage={assistantStage} context={copilotContext} handoffInstruction={copilotHandoff} onHandoffConsumed={onCopilotHandoffConsumed} items={items} roles={roles} discountPct={discountPct} taxConfig={taxConfig} priceBookVersion={priceBookVersion} quoteId={quoteId} disabled={editingDisabled} onApply={actions => applyCopilot(actions, basis)} onUndo={() => { if (!builder.canUndo) return false; builder.undo(); return true; }} />
    </div>
  );
}
