import { pricingAdvice } from "@contracts/pricingAdvice";
import { createBusinessId } from "@/lib/businessId";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, Loader2, Sparkles, Undo2 } from "lucide-react";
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
  type OptimizePlan,
  type ProjectQuoteConfigLike,
} from "@contracts/builder";
import { computeQuote, QuoteConfigSchema, stableStringify, type PriceBookCatalogEntry, type PriceBookRules } from "@contracts/quote";
import { buildBuilderSchedule } from "@contracts/builderSchedule";
import type { BuilderEstimateResult } from "@contracts/quoteBuilderEstimate";
import { trpc } from "@/providers/trpc";
import { useQuoteBuilder } from "@/hooks/useQuoteBuilder";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BuilderCopilot } from "@/components/quote/BuilderCopilot";
import { BuilderKpiBar } from "@/components/quote/BuilderKpiBar";
import { QuoteAdviceSection } from "@/components/quote/QuoteAdviceSection";
import { BuilderItemsEditor } from "@/components/quote/BuilderItemsEditor";
import { QuoteRequirementInput } from "@/components/quote/QuoteRequirementInput";
import { EstimateQuestionsPanel } from "@/components/quote/EstimateQuestionsPanel";
import { WorkBlockLibrary } from "@/components/quote/WorkBlockLibrary";
import { AddIconButton, AssembleButton, GhostAddButton } from "@/components/quote/AddButtons";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";
import type { BuilderDraft, RequirementDraft } from "@/lib/quoteDraft";

type Props = {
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

/** 需求输入与报价共用同一份明细，AI 生成后即可编辑和保存。 */
export function BuilderPanel({ roles, priceBookId, priceBookVersion, priceBookHash, priceBookRules, catalog = [], taxConfig = DEFAULT_TAX_CONFIG, onSendToQuote, onAiTitle, onStageChange, initialItems = [], initialDiscount = 100, initialDraft, onDraftChange, onConfigChange, disabled = false }: Props) {
  const defaultRoleId = roles[0]?.id ?? "";
  const builder = useQuoteBuilder(initialDraft?.items ?? initialItems, initialDraft?.discountPct ?? initialDiscount);
  const { items, discountPct } = builder;
  const [latestEstimate, setEstimateResult] = useState<BuilderEstimateResult | null>(initialDraft?.estimate ?? null);
  const [requirementDraft, setRequirementDraft] = useState<RequirementDraft>(initialDraft?.requirement ?? { text: "", materials: [], completed: false });
  const [aiBusy, setAiBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [parallel, setParallel] = useState(2);
  const [targetTotal, setTargetTotal] = useState("");
  const [targetError, setTargetError] = useState("");
  const [aiStatus, setAiStatus] = useState("");
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [plans, setPlans] = useState<OptimizePlan[] | null>(null);
  const [plansFor, setPlansFor] = useState("");
  const [selectedCatalogKeys, setSelectedCatalogKeys] = useState<Set<string>>(() => new Set());
  const basis = stableStringify({ items, discountPct, roles, taxConfig });
  const currentBasis = useRef(basis);
  const detailsHeading = useRef<HTMLDivElement>(null);
  const [generatedItemIds, setGeneratedItemIds] = useState<Set<string>>(() => new Set(initialDraft?.generatedItemIds));
  useEffect(() => { currentBasis.current = basis; }, [basis]);
  useEffect(() => {
    onDraftChange?.({ items, discountPct, generatedItemIds: items.filter(item => generatedItemIds.has(item.id)).map(item => item.id), estimate: latestEstimate, requirement: requirementDraft });
  }, [items, discountPct, generatedItemIds, latestEstimate, requirementDraft, onDraftChange]);
  const optimize = trpc.quote.optimizeWithAi.useMutation();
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
  const schedule = useMemo(() => buildBuilderSchedule(items, roles, taxConfig, parallel), [items, roles, taxConfig, parallel]);
  useEffect(() => { onConfigChange?.(pricing.error ? null : prepared.config); }, [onConfigChange, prepared.config, pricing.error]);
  const effortDays = Math.round(summary.lines.reduce((total, line) => total + line.effortDays, 0) * 100) / 100;
  const hasItems = items.length > 0;
  useEffect(() => { onStageChange?.(hasItems ? "review" : "requirements"); }, [hasItems, onStageChange]);
  const estimateResult = latestEstimate && items.some(item => latestEstimate.items.some(estimated => estimated.id === item.id)) ? latestEstimate : null;
  const editingDisabled = disabled || aiBusy;

  const priceAdvice = pricingAdvice(summary, taxConfig.marginFloorPct);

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

  function applyReverseDiscount() {
    const pct = targetTotal.trim() ? reverseDiscountPct(items, roles, Number(targetTotal), taxConfig) : null;
    setTargetError(pct === null ? "当前明细无法折到这个预算，请调整预算或本项固定折扣。" : "");
    if (pct !== null) builder.setDiscount(pct, `按预算调整应付比例 ${pct}%`);
  }

  async function requestOptimize() {
    const requestedBasis = basis;
    setPlans(null); setAiStatus("");
    const budget = targetTotal.trim() ? Number(targetTotal) : null;
    try {
      const result = await optimize.mutateAsync({ items, roles, discountPct, taxConfig, budgetTotal: budget !== null && Number.isFinite(budget) && budget >= 0 ? budget : null });
      if (requestedBasis !== currentBasis.current) { setAiStatus("明细刚刚有变化，请重新调价。"); return; }
      setPlans(result.plans); setPlansFor(requestedBasis);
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
    <div className="min-w-0 space-y-5">
      {priceBookId != null && (
        <QuoteRequirementInput priceBookId={priceBookId} priceBookVersion={priceBookVersion} priceBookHash={priceBookHash} hasItems={hasItems} replacesEstimate={items.some(item => generatedItemIds.has(item.id))} initialDraft={initialDraft?.requirement} onDraftChange={setRequirementDraft} disabled={disabled} onEstimated={receiveEstimate} onBusyChange={setAiBusy} />
      )}

      {catalog.length > 0 && (
        <section aria-label="从标准价目表添加" className="overflow-hidden rounded-2xl border border-zinc-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900">从标准价目表添加</h2>
              <p className="mt-0.5 text-xs leading-5 text-zinc-500">人力、硬件一体机、Token 年包、云主机、软件 License、差旅包干都可一键勾选插入；单价、成本与税目自动带出，插入后可直接改数量与单价。</p>
            </div>
            <AssembleButton count={selectedCatalogKeys.size} onClick={insertSelectedCatalogEntries} label="把勾选的价目加入报价单" />
          </div>
          <div className="grid gap-3 border-t border-zinc-100 p-3 sm:p-4 lg:grid-cols-2">
            {CATALOG_GROUPS.map(category => {
              const entries = catalog.filter(entry => entry.category === category);
              if (!entries.length) return null;
              return (
                <div key={category} className="min-w-0 rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <p className="text-xs font-medium text-zinc-800">{BUILDER_CATALOG_CATEGORY_LABEL[category].label}</p>
                    <span className="text-[10px] text-zinc-500">{BUILDER_CATALOG_CATEGORY_LABEL[category].hint}</span>
                  </div>
                  <ul className="mt-2 space-y-1.5">
                    {entries.map(entry => {
                      const selected = selectedCatalogKeys.has(entry.key);
                      return (
                        <li key={entry.key}>
                          <button
                            type="button"
                            aria-pressed={selected}
                            aria-label={`勾选价目 ${entry.name}`}
                            disabled={editingDisabled}
                            onClick={() => toggleCatalogEntry(entry.key)}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors motion-reduce:transition-none disabled:opacity-50",
                              selected ? "border-red-200 bg-red-50/70" : "border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50"
                            )}
                          >
                            <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border text-[10px] font-semibold", selected ? "border-red-600 bg-red-600 text-white" : "border-zinc-300 text-transparent")} aria-hidden>✓</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-zinc-800">{entry.name}</span>
                              <span className="block truncate text-[10px] tabular-nums text-zinc-500">{formatCents(entry.listPrice * 100)} {BUILDER_UNIT_LABEL[entry.unit].label} · {TAX_CATEGORY_META[entry.taxCategory].shortLabel}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {!hasItems && (
        <div className="text-center">
          <button type="button" disabled={editingDisabled} onClick={() => setManualOpen(value => !value)} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40">
            已经知道工作量？手动添加<ChevronDown className={cn("size-3.5 transition-transform", manualOpen && "rotate-180")} />
          </button>
        </div>
      )}

      {hasItems && <BuilderKpiBar summary={summary} discountPct={discountPct} effortDays={effortDays} itemCount={items.length} floorPct={taxConfig.marginFloorPct} hardwareFloorPct={taxConfig.hardwareMarginFloorPct} />}

      <fieldset disabled={editingDisabled} className="min-w-0 space-y-5">
        {aiStatus && <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800">{aiStatus}</p>}

        {hasItems && (
          <>
            {estimateResult && (
              <div ref={detailsHeading} tabIndex={-1} className="quote-v3-rise scroll-mt-24 rounded-2xl border border-emerald-100 bg-gradient-to-r from-emerald-50/50 via-white to-white p-5 outline-none sm:p-6">
                <div className="flex items-start gap-3.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm"><Check className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold tracking-tight text-zinc-900">{estimateResult.title}</h3>
                      <span className="rounded-full bg-white/90 px-2 py-0.5 text-[10px] text-zinc-500 ring-1 ring-zinc-200/80">可直接修改</span>
                      {estimateResult.questions.length > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">{estimateResult.questions.length} 项待确认</span>}
                    </div>
                    <p className="mt-0.5 text-[11px] font-medium uppercase tracking-[0.14em] text-emerald-700">已生成报价草稿</p>
                    <p className="mt-1.5 max-w-[72ch] text-sm leading-6 text-zinc-600">{estimateResult.summary}</p>
                    {estimateResult.calibration && (
                      <div aria-label="本次估算参考" className="mt-3 rounded-xl border border-zinc-200/80 bg-white/80 px-3 py-2.5 text-xs leading-6 text-zinc-600">
                        <p>{estimateResult.calibration.status === "applied" ? `参考 ${estimateResult.calibration.independentQuotes} 个同类项目：工作量由 ${estimateResult.calibration.uncalibratedDays} 人天调整为 ${estimateResult.calibration.adjustedDays} 人天。` : "同类项目经验尚未用于调整本次人天。"}</p>
                        <p className="text-zinc-500">{estimateResult.calibration.reason}</p>
                        {estimateResult.memoryReferences.length > 0 && <details className="mt-1"><summary className="w-fit cursor-pointer text-red-700">已参考 {estimateResult.memoryReferences.length} 条团队经验</summary><ul className="mt-2 space-y-2">{estimateResult.memoryReferences.map(memory => <li key={memory.id} className="rounded-lg bg-zinc-50 px-3 py-2"><a className="font-medium text-red-700 hover:underline" href={`#/quotes/${memory.quoteId}`}>{memory.quoteNo} · {memory.customerName}</a><p className="whitespace-pre-wrap break-words">{memory.content}</p></li>)}</ul></details>}
                      </div>
                    )}
                    {estimateResult.questions.length > 0 && (
                      <div className="mt-3">
                        <EstimateQuestionsPanel
                          questions={estimateResult.questions}
                          quoteLabel={{ quoteNo: "", title: estimateResult.title, issuedOn: new Date().toLocaleDateString("zh-CN") }}
                          disabled={editingDisabled}
                          onBackfillRequirement={appendix => {
                            setRequirementDraft(current => ({ ...current, text: [current.text, appendix].filter(Boolean).join("\n\n").slice(0, 8000) }));
                            setManualOpen(false);
                          }}
                        />
                      </div>
                    )}
                    {(estimateResult.assumptions.length > 0 || estimateResult.evidence.length > 0) && (
                      <details className="mt-3">
                        <summary className="w-fit cursor-pointer text-xs text-zinc-500 transition-colors hover:text-zinc-800">查看估算假设与客户原文依据</summary>
                        <div className="mt-3 grid gap-4 rounded-xl border border-zinc-200/80 bg-white/90 p-4 text-xs leading-6 text-zinc-600 lg:grid-cols-2">
                          {estimateResult.assumptions.length > 0 && <div><p className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">本次估算的假设</p><ul className="space-y-1.5">{estimateResult.assumptions.map((assumption, index) => <li key={index} className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>{assumption}</span></li>)}</ul></div>}
                          {estimateResult.evidence.length > 0 && <div className="lg:col-span-2"><p className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">客户原文依据</p><ul className="space-y-2">{estimateResult.evidence.map((evidence, index) => <li key={index} className="rounded-lg bg-zinc-50 px-3 py-2"><span className="text-zinc-500">{estimateResult.items.find(item => item.id === evidence.itemId)?.name}：</span>{evidence.quote}</li>)}</ul></div>}
                        </div>
                      </details>
                    )}
                  </div>
                </div>
              </div>
            )}

            <BuilderItemsEditor summary={summary} roles={roles} taxConfig={taxConfig} onUpdate={builder.updateItem} onAdd={() => builder.addItem(newItem(defaultRoleId))} onRemove={builder.removeItem} onDuplicate={builder.duplicateItem} onMove={builder.moveItem} />

            {(prepared.error || pricing.error) && <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800">{pricing.error || prepared.error}</p>}

            <details className="rounded-xl border border-zinc-200 bg-white">
              <summary className="cursor-pointer px-5 py-4 text-sm text-zinc-600">交付排期参考 <span className="ml-2 text-xs text-zinc-500">按明细工作量估算</span></summary>
              <div className="space-y-4 border-t border-zinc-100 p-5">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <label className="space-y-1.5 text-xs text-zinc-500"><span className="block">同时投入人数</span><Input aria-label="同时投入人数" type="number" min={1} max={20} step={1} value={parallel} onChange={event => setParallel(Math.max(1, Math.min(20, Math.trunc(Number(event.target.value)) || 1)))} className="h-9 w-24 rounded-lg" /></label>
                  <p className="text-xs leading-5 text-zinc-500">按当前明细顺序和各自工作量估算，合计 <strong className="font-medium text-zinc-800">{schedule.spanDays} 个工作日</strong>；仅作排期参考，不影响报价。</p>
                </div>
                <div className="space-y-2">
                  {schedule.bars.map(bar => (
                    <div key={bar.id} className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-xs text-zinc-700">{bar.name}<span className="ml-2 text-zinc-500">{bar.roleName}</span></p>
                        <div className="relative mt-1 h-2 overflow-hidden rounded-full bg-zinc-100">
                          <div className="absolute h-full rounded-full bg-red-500" style={{ left: `${bar.leftPct}%`, width: `${Math.max(bar.widthPct, 2)}%` }} />
                        </div>
                      </div>
                      <p className="text-right text-[11px] tabular-nums text-zinc-500">{bar.effortDays} 人天 · {bar.stageDays} 天</p>
                    </div>
                  ))}
                </div>
              </div>
            </details>

            <QuoteAdviceSection summary={summary} taxConfig={taxConfig} advice={priceAdvice} />
            <details className="rounded-xl border border-zinc-200 bg-white">
              <summary className="cursor-pointer px-5 py-4 text-sm text-zinc-600">价格与内部核算 <span className="ml-2 text-xs text-zinc-500">折扣、税费、成本与毛利</span></summary>
              <div className="space-y-5 border-t border-zinc-100 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
                  <p>未税 {formatCents(summary.totals.revenueCents)} · 税费 {formatCents(summary.totals.taxCents)} · 附加税及印花税 {formatCents(summary.totals.surchargeCents)}{summary.totals.rebateCents > 0 ? ` · 退税红利 ${formatCents(summary.totals.rebateCents)}` : ""}</p>
                  {summary.missingCostRates ? <p className="text-amber-700">部分角色未配置内部成本，请联系管理员补充后核对利润。</p> : summary.belowFloor ? <p className="text-rose-700">真实毛利已跌破红线（{summary.redlineBreaches.map(item => `${item.label} ${item.marginPct.toFixed(1)}% < ${item.floorPct}%`).join("；")}），不论折扣多少都需要主管审批。</p> : null}
                </div>
                <div className="flex flex-wrap items-end gap-4">
                  <label className="space-y-1.5 text-xs text-zinc-500"><span className="block">整单应付比例（100% 为原价）</span><Input aria-label="整单应付比例" type="number" min={0} max={100} step={0.1} value={discountPct} onChange={event => builder.setDiscount(Math.max(0, Math.min(100, Number(event.target.value) || 0)))} className="h-9 w-36 rounded-lg" /></label>
                  <div className="space-y-1.5"><label htmlFor="builder-budget" className="block text-xs text-zinc-500">客户含税预算（元）</label><div className="flex gap-2"><Input id="builder-budget" type="number" min={0} value={targetTotal} onChange={event => { setTargetTotal(event.target.value); setTargetError(""); }} className="h-9 w-36 rounded-lg" /><Button variant="outline" onClick={applyReverseDiscount} disabled={!targetTotal}>按预算调折扣</Button></div></div>
                  <Button variant="outline" onClick={() => void requestOptimize()} disabled={optimize.isPending || !prepared.config || !!pricing.error}>{optimize.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}帮我调价</Button>
                </div>
                {targetError && <p role="alert" className="text-xs text-red-600">{targetError}</p>}
              </div>
            </details>
          </>
        )}

        {(hasItems || manualOpen) && (
          <details open={!hasItems && manualOpen ? true : undefined} className="rounded-xl border border-zinc-200 bg-white">
            <summary className="cursor-pointer px-5 py-4 text-sm text-zinc-600">从常用服务添加</summary>
            <div className="space-y-4 border-t border-zinc-100 p-4">
              <div className="grid gap-2 sm:grid-cols-3">
                {Object.values(BUNDLES).map(bundle => (
                  <AddIconButton
                    key={bundle.key}
                    label={bundle.label}
                    hint={`${bundle.items.length} 项交付明细`}
                    onClick={() => addBundle(bundle.key)}
                  />
                ))}
              </div>
              <GhostAddButton
                label="手动添加一项"
                onClick={() => builder.addItem(newItem(defaultRoleId))}
                disabled={items.length >= MAX_BUILDER_ITEMS}
                className="w-full sm:w-auto"
              />
              <WorkBlockLibrary onAssemble={assembleWorkBlocks} defaultRoleId={defaultRoleId} />
            </div>
          </details>
        )}

        {plans && plansFor === basis && (
          <div className="grid gap-3 md:grid-cols-3">
            {plans.map(plan => (
              <div key={plan.key} className="rounded-xl border border-zinc-200 bg-white p-4">
                <p className="text-sm font-medium text-zinc-900">{plan.title}</p>
                <p className="mt-2 text-xs leading-5 text-zinc-500">{plan.description}</p>
                <p className="mt-3 text-xl font-semibold tabular-nums text-zinc-900">{formatCents(plan.grandTotal * 100)}</p>
                <p className={cn("mt-1 text-xs", plan.meetsFloor ? "text-zinc-500" : "text-amber-700")}>毛利率 {plan.marginPct.toFixed(1)}%{plan.meetsFloor ? "" : " · 低于底线"}</p>
                <Button size="sm" variant="outline" className="mt-4 w-full" onClick={() => applyPlan(plan)}>采用此方案</Button>
              </div>
            ))}
          </div>
        )}

        {!hasItems && builder.canUndo && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-5 py-3">
            <p className="text-sm text-zinc-500">明细已清空，可以撤销恢复。</p>
            <Button variant="ghost" size="sm" onClick={builder.undo}><Undo2 className="size-4" />撤销</Button>
          </div>
        )}

        {hasItems && (
          <div className="z-20 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-200 bg-white/95 px-5 py-4 shadow-[0_8px_30px_-16px_rgba(0,0,0,0.22)] backdrop-blur sm:px-6 lg:sticky lg:bottom-3">
            <div>
              <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-zinc-500">含税总价</p>
              <p aria-label="底部含税总价" className="mt-1 text-xl font-semibold leading-none tracking-[-0.02em] tabular-nums text-zinc-900">{formatCents(summary.totals.totalCents)}</p>
              <p className="mt-1.5 text-[11px] text-zinc-500">{items.length} 项交付 · {effortDays} 人天 · 毛利 {summary.missingCostRates ? "待补全" : `${summary.marginPct.toFixed(1)}%`}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={builder.undo} disabled={!builder.canUndo} title={builder.undoLabel || "暂无可撤销操作"}><Undo2 className="size-4" />撤销</Button>
              <Button variant="outline" size="sm" onClick={() => setCopilotOpen(true)}><Sparkles className="size-3.5" />让 AI 帮我改</Button>
              {onSendToQuote && <Button className="h-10 rounded-lg px-5" onClick={() => estimateId ? onSendToQuote(items, discountPct, estimateId) : onSendToQuote(items, discountPct)} disabled={!prepared.config || !!pricing.error}>保存报价单<ArrowRight className="size-4" /></Button>}
            </div>
          </div>
        )}
      </fieldset>
      <BuilderCopilot open={copilotOpen} onClose={() => setCopilotOpen(false)} items={items} roles={roles} discountPct={discountPct} taxConfig={taxConfig} disabled={editingDisabled} onApply={actions => applyCopilot(actions, basis)} />
    </div>
  );
}
