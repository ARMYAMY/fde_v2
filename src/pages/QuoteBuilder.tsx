import { createBusinessId } from "@/lib/businessId";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { History, Loader2, Save } from "lucide-react";
import { builderTaxConfigFromRules, computeQuote, priceBookCatalogEntries, QuoteConfigSchema, stableStringify, type PriceBookRules } from "@contracts/quote";
import { builderItemsToProjectConfig, DEFAULT_TAX_CONFIG, type BuilderItem, type BuilderRole, type ProjectQuoteConfigLike } from "@contracts/builder";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useNotify } from "@/components/common/AppNotifications";
import { BuilderPanel } from "@/components/quote/BuilderPanel";
import { OpenjiuwenKbDraftSection } from "@/components/quote/OpenjiuwenKbDraftSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog } from "@/components/ui/dialog";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { QuotePageHeader, QuoteStepTrail } from "@/components/quote/QuotePageHeader";
import { displayPriceBookName, formatCents } from "@/lib/quote";
import { readQuoteDraft, removeQuoteDraft, writeQuoteDraft, type BuilderDraft } from "@/lib/quoteDraft";
import { useConfirm } from "@/components/common/AppConfirm";

/** 新建报价永远从空白开始；只有显式带 ?draft= 时才恢复旧草稿。 */
const EMPTY_BUILDER_DRAFT: BuilderDraft = {
  items: [], discountPct: 100, generatedItemIds: [], estimate: null,
  requirement: { text: "", materials: [], completed: false },
};

export default function QuoteBuilder() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const utils = trpc.useUtils();
  const { user } = useAuth();
  /** 入口带参：项目详情 / 客户详情跳转时预填客户并落关联；只用于新报价，不再抢在显式恢复之前生效。 */
  const entryProjectId = Number(searchParams.get("projectId")) || null;
  const entryCustomerGroupId = Number(searchParams.get("customerGroupId")) || null;
  const entryCustomerName = searchParams.get("customerName")?.trim() ?? "";
  const requestedDraftId = searchParams.get("draft")?.trim() || null;
  const fromTemplate = searchParams.get("from") === "template";
  const [draftId] = useState(() => requestedDraftId ?? createBusinessId());
  const [restored] = useState(() => {
    if (!requestedDraftId) return null;
    try { return readQuoteDraft(sessionStorage, user?.id, requestedDraftId); } catch { return null; }
  });
  const [builderDraft, setBuilderDraft] = useState<BuilderDraft | null>(restored?.builder ?? null);
  const [storageFailed, setStorageFailed] = useState(false);
  const saved = useRef(false);
  const saveRequest = useRef({ id: restored?.requestId ?? createBusinessId(), signature: restored?.requestSignature ?? "" });
  const [requestVersion, setRequestVersion] = useState(0);
  // 新报价也把 draftId 写进地址：刷新或从历史返回时接回同一份草稿；列表「新建报价」不带参时始终是空白。
  useEffect(() => {
    if (searchParams.get("draft") === draftId) return;
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.set("draft", draftId);
      return next;
    }, { replace: true });
  }, [searchParams, draftId, setSearchParams]);
  const catalogs = trpc.quote.catalogs.list.useQuery(undefined, { retry: false });
  const activeBook = catalogs.data?.find(book => book.status === "active");
  const rules = activeBook?.rulesJson as PriceBookRules | undefined;
  const roles: BuilderRole[] = useMemo(() => (rules?.laborRoles ?? []).map(role => ({ id: role.key, name: role.name, costPerDay: role.costDailyRate, pricePerDay: role.dailyRate })), [rules]);
  /** 四大类全口径价目表：人力复用角色单价，硬件/云/软件/差旅取 catalogItems。 */
  const catalog = useMemo(() => { try { return rules ? priceBookCatalogEntries(rules) : []; } catch { return []; } }, [rules]);
  const taxConfig = useMemo(() => rules ? builderTaxConfigFromRules(rules) : DEFAULT_TAX_CONFIG, [rules]);
  const [pending, setPending] = useState<{ items: BuilderItem[]; config: ProjectQuoteConfigLike; priceBookId: number; totalCents: number } | null>(null);
  const [title, setTitle] = useState(restored?.title ?? "");
  const [customerName, setCustomerName] = useState(restored?.customerName ?? entryCustomerName);
  const [selectedCustomerGroupId, setSelectedCustomerGroupId] = useState<number | null>(restored?.customerName ? null : entryCustomerGroupId);
  const [customerFilter, setCustomerFilter] = useState(restored?.customerName ?? entryCustomerName);
  const customerOptions = trpc.quote.customerOptions.useQuery(undefined, { retry: false });
  // 从项目详情进入时读取项目客户，自动预填并建立主档关联；用户已输入时不覆盖。
  const projectEntry = trpc.project.get.useQuery({ projectId: entryProjectId ?? 0 }, { enabled: entryProjectId != null, retry: false, staleTime: 60_000 });
  useEffect(() => {
    const detail = projectEntry.data;
    if (!detail) return;
    const name = detail.customerName.trim();
    const groupId = detail.project.customerGroupId ?? null;
    // 与 eslint.config.js 中“报价表单草稿”同一条豁免理由：仅当服务器数据到达且用户尚未输入时预填，
    // 属显式变化驱动的一次性同步，不是级联渲染；改用衍生值会让“用户手动清空后再次刷新又回填”变成永远不回填。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCustomerName(current => (current.trim() ? current : name));
    setCustomerFilter(current => (current.trim() ? current : name));
    setSelectedCustomerGroupId(current => current ?? groupId);
  }, [projectEntry.data]);
  // 主档模糊建议：normalize 规则与服务端一致（去空格/小写），双向包含匹配；已选中项置顶。
  const customerSuggestions = useMemo(() => {
    const list = customerOptions.data ?? [];
    const kw = customerFilter.trim().toLowerCase().replace(/[\s ]+/g, "");
    const filtered = kw
      ? list.filter(item => {
          const name = item.name.toLowerCase().replace(/[\s ]+/g, "");
          return name.includes(kw) || kw.includes(name);
        })
      : list;
    const selected = filtered.find(item => item.customerGroupId === selectedCustomerGroupId && item.name === customerName);
    return (selected ? [selected, ...filtered.filter(item => item !== selected)] : filtered).slice(0, 8);
  }, [customerOptions.data, customerFilter, selectedCustomerGroupId, customerName]);
  const [createError, setCreateError] = useState("");
  const [stage, setStage] = useState<1 | 2>(1);
  const notify = useNotify();
  const restoredNoticeShown = useRef(false);
  const handleStageChange = useCallback((next: "requirements" | "review") => setStage(next === "review" ? 2 : 1), []);

  // —— 离开保护：未保存内容时，关闭/刷新标签页弹原生确认，页头返回先过统一确认弹窗 ——
  // saved 是渲染外语义（保存成功/用户确认离开），用 state 镜像给渲染与 effect 用。
  const [unsaved, setUnsaved] = useState(false);
  const hasUnsavedContent = Boolean(
    builderDraft && (
      builderDraft.items.length > 0
      || builderDraft.requirement.text.trim().length > 0
      || builderDraft.requirement.materials.length > 0
      || title.trim().length > 0
      || customerName.trim().length > 0
    ),
  );
  useEffect(() => {
    if (!hasUnsavedContent) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [hasUnsavedContent]);
  const guardedBack = useCallback(async () => {
    if (hasUnsavedContent && !unsaved) {
      const leave = await confirm({
        title: "放弃本次报价？",
        description: "需求与明细已在本标签页暂存（刷新可恢复），但离开后请从同一标签页回来继续；关闭标签页会丢失。",
        confirmLabel: "仍要离开",
        cancelLabel: "继续编辑",
        tone: "brand",
      });
      if (!leave) return;
    }
    setUnsaved(true); // 用户已确认离开或已保存，不再拦截
    saved.current = true;
    navigate("/quotes");
  }, [confirm, hasUnsavedContent, unsaved, navigate]);
  const createQuote = trpc.quote.create.useMutation({
    onSuccess: result => {
      saved.current = true;
      try { removeQuoteDraft(sessionStorage, user?.id, draftId); } catch { /* 服务端已保存。 */ }
      void utils.quote.list.invalidate();
      setPending(null); setCreateError("");
      navigate(`/quotes/${result.quote.id}`);
    },
    onError: error => setCreateError(error.message),
  });

  useEffect(() => {
    if (saved.current || !builderDraft || !user?.id) return;
    const hasContent = builderDraft.items.length > 0 || builderDraft.requirement.text.trim() || builderDraft.requirement.materials.length > 0 || title.trim() || customerName.trim();
    if (!hasContent) return;
    try {
      const ok = writeQuoteDraft(sessionStorage, user.id, { version: 2, draftId, savedAt: Date.now(), priceBookHash: activeBook?.contentHash ?? restored?.priceBookHash ?? "", title, customerName, requestId: saveRequest.current.id, requestSignature: saveRequest.current.signature, builder: builderDraft });
      setStorageFailed(!ok);
    } catch { setStorageFailed(true); }
  }, [builderDraft, title, customerName, user?.id, draftId, activeBook?.contentHash, restored?.priceBookHash, requestVersion]);

  // 只在显式继续旧草稿时说明恢复；新建报价和模板载入不弹恢复提示。
  useEffect(() => {
    if (!restored || fromTemplate || restoredNoticeShown.current || catalogs.isLoading) return;
    restoredNoticeShown.current = true;
    const priceBookChanged = Boolean(activeBook && restored.priceBookHash !== activeBook.contentHash);
    notify.info(
      "已继续上次未保存的报价",
      priceBookChanged ? "价目表已更新，金额已按最新版本重算，请核对后保存。" : "需求材料和人工修改均已保留。",
      { icon: History, dedupeKey: "quote-builder-restored", durationMs: 4200 },
    );
  }, [restored, fromTemplate, catalogs.isLoading, activeBook, notify]);

  function openCreate(items: BuilderItem[], discountPct: number, estimateId?: string) {
    if (!activeBook || !rules) return;
    try {
      const config = { ...builderItemsToProjectConfig(items, discountPct, taxConfig), ...(estimateId ? { estimateId } : {}) };
      const breakdown = computeQuote(QuoteConfigSchema.parse(config), rules, activeBook.version);
      setPending({ items: config.mixedItems, config, priceBookId: activeBook.id, totalCents: breakdown.totals.totalCents });
      setCreateError("");
    } catch (error) {
      const message = error instanceof Error ? error.message : "请检查报价明细后再保存。";
      setCreateError(message);
      notify.error("未能生成报价单", message);
    }
  }

  function handleCreate() {
    if (!pending || !title.trim() || !customerName.trim() || createQuote.isPending) return;
    const input = { title: title.trim(), customerName: customerName.trim(), customerGroupId: selectedCustomerGroupId, projectId: entryProjectId, config: pending.config, priceBookId: pending.priceBookId };
    const signature = stableStringify(input);
    if (saveRequest.current.signature !== signature) {
      saveRequest.current = { id: createBusinessId(), signature };
      setRequestVersion(value => value + 1);
    }
    createQuote.mutate({ ...input, requestId: saveRequest.current.id });
  }

  return (
    <div className="-m-4 min-h-[calc(100vh-57px)] bg-zinc-100 p-4 lg:-m-6 lg:p-6">
    <div className="quote-theme mx-auto w-full max-w-6xl space-y-6 pb-28">
      <QuotePageHeader onBack={() => void guardedBack()} eyebrow="FDE · QUOTATION WORKSPACE" title={restored ? "继续未保存的报价" : "新建报价"} description={restored ? "上次离开时的需求和明细已保留，核对后继续生成或保存。" : "整理需求、核对明细，生成报价单。"} actions={<QuoteStepTrail current={stage} />} />

      {storageFailed && <p role="alert" className="rounded-xl border border-red-200/70 bg-red-50 px-4 py-3 text-sm text-red-700">当前浏览器无法暂存草稿，请在离开页面前保存报价单。</p>}
      {catalogs.isLoading ? (
        <div role="status" className="flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-white py-20 text-sm text-zinc-500"><Loader2 className="size-4 animate-spin" />正在准备公司价目表…</div>
      ) : catalogs.error ? (
        <div role="alert" className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600"><p>暂时未能加载公司价目表，请重试。</p><Button variant="outline" onClick={() => void catalogs.refetch()}>重新加载</Button></div>
      ) : roles.length === 0 || !activeBook ? (
        <div className="quote-v3-rise flex flex-col items-center gap-4 rounded-xl border border-zinc-200/80 bg-white px-6 py-10 text-center shadow-xs">
          <svg viewBox="0 0 120 72" className="h-18 w-30" fill="none" aria-hidden="true">
            <rect x="8" y="14" width="70" height="46" rx="6" stroke="#D4D4D8" strokeWidth="2" fill="#FFFFFF" />
            <rect x="16" y="24" width="34" height="4" rx="2" fill="#FECACA" />
            <rect x="16" y="34" width="46" height="3" rx="1.5" fill="#E4E4E7" />
            <rect x="16" y="42" width="28" height="3" rx="1.5" fill="#E4E4E7" />
            <rect x="16" y="50" width="40" height="3" rx="1.5" fill="#E4E4E7" />
            <circle cx="92" cy="46" r="16" fill="#FEF2F2" stroke="#ed1c24" strokeWidth="2" />
            <path d="M86 46l4 4 8-9" stroke="#ed1c24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M92 22v6M104 30l-4 4" stroke="#E4E4E7" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <p className="max-w-[52ch] text-sm leading-6 text-zinc-600">需要先由管理员在「报价 → 价目表」中设置服务角色和单价，之后即可自动估算报价。</p>
        </div>
      ) : (
        <>
          {/* LANE-A:shell 页面容器：灰底白卡由页面提供，原来的「计价基线」长条已并入需求卡底部，不再单独占一行 */}
          <BuilderPanel roles={roles} catalog={catalog} priceBookId={activeBook.id} priceBookVersion={activeBook.version} priceBookHash={activeBook.contentHash} priceBookRules={rules} taxConfig={taxConfig} assistantStage="builder" draftScope={draftId} initialDraft={restored?.builder ?? EMPTY_BUILDER_DRAFT} onDraftChange={setBuilderDraft} onAiTitle={suggestion => setTitle(current => current || suggestion)} onStageChange={handleStageChange} onSendToQuote={openCreate} disabled={createQuote.isPending} baseline={{ bookName: displayPriceBookName(activeBook.name), version: activeBook.version, roleCount: roles.length, catalogCount: catalog.length, taxSummary: `服务 ${taxConfig.serviceTaxPct}% / 硬件 ${taxConfig.hardwareTaxPct}% / 软件 ${taxConfig.softwareLicenseTaxPct}%（退 ${taxConfig.softwareLicenseTaxPct - taxConfig.selfSoftwareEffectiveTaxPct}%）/ 技术开发 0%`, floorSummary: `红线 软件 ${taxConfig.marginFloorPct}% / 硬件 ${taxConfig.hardwareMarginFloorPct}% · 人月按 ${taxConfig.daysPerMonth} 天折算`, onOpenPriceBook: () => navigate("/quotes/price-book") }} />
          {builderDraft && !storageFailed && user?.id && <p className="text-center text-xs leading-5 text-zinc-500">未保存的报价由当前账号在此标签页暂存，并出现在报价列表的「进行中的报价」；保存报价后自动清除。</p>}
          {(!builderDraft || builderDraft.items.length === 0) && <OpenjiuwenKbDraftSection requirement={builderDraft?.requirement.text ?? ""} customerName={customerName || null} disabled={createQuote.isPending} />}
        </>
      )}
      <Dialog open={pending !== null} onOpenChange={open => { if (!open && !createQuote.isPending) setPending(null); }}>
        <QuoteDialogContent className="sm:max-w-md" onEscapeKeyDown={event => { if (createQuote.isPending) event.preventDefault(); }} onInteractOutside={event => { if (createQuote.isPending) event.preventDefault(); }}>
          <QuoteDialogHeader
            icon={Save}
            title="保存报价单"
            description="补充客户和标题，保存后就可以预览、导出或继续修改。"
          />
          <div className="space-y-4 py-1">
            <div className="flex items-center justify-between rounded-xl bg-zinc-50 px-4 py-3"><span className="text-xs text-zinc-500">{pending?.items.length ?? 0} 项交付 · 含税总价</span><span className="text-lg font-semibold tabular-nums text-zinc-900">{formatCents(pending?.totalCents ?? 0)}</span></div>
            {entryProjectId != null && (
              <p className="rounded-lg bg-zinc-50 px-3 py-2 text-[11px] leading-4 text-zinc-500">本次报价来自项目详情，客户与项目关联已自动带入；保存后可在项目与客户名下同时查到。</p>
            )}
            <label className="block space-y-1.5 text-sm"><span className="text-zinc-600">客户名称</span><Input autoFocus disabled={createQuote.isPending} value={customerName} onChange={event => { setCustomerName(event.target.value); setSelectedCustomerGroupId(null); setCustomerFilter(event.target.value); setCreateError(""); }} placeholder="输入客户或公司名称，可从系统客户库选择" maxLength={200} aria-autocomplete="list" /></label>
            {customerSuggestions.length > 0 && (
              <div className="rounded-xl border border-zinc-200 bg-white" role="listbox" aria-label="系统客户库建议">
                <p className="border-b border-zinc-100 px-3 py-1.5 text-[10px] font-medium tracking-[0.1em] text-zinc-400">系统客户库 · 共 {(customerOptions.data ?? []).length} 位 · 点击关联</p>
                <ul className="max-h-40 overflow-y-auto py-1">
                  {customerSuggestions.map(item => (
                    <li key={`${item.name}-${item.customerGroupId ?? "none"}`}>
                      <button
                        type="button"
                        className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm transition-colors ${selectedCustomerGroupId === item.customerGroupId && customerName === item.name ? "bg-red-50 font-medium text-red-700" : "text-zinc-700 hover:bg-zinc-50"}`}
                        onClick={() => { setCustomerName(item.name); setSelectedCustomerGroupId(item.customerGroupId); setCustomerFilter(""); setCreateError(""); }}
                      >
                        <span className="min-w-0 truncate">{item.name}</span>
                        {item.customerGroupId != null ? <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500">已关联主档</span> : <span className="shrink-0 text-[10px] text-zinc-300">未建主档</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {customerOptions.data != null && customerOptions.data.length === 0 && (
              <p className="rounded-lg bg-zinc-50 px-3 py-2 text-[11px] leading-4 text-zinc-400">系统客户库暂无客户。可先在「客户」模块建档，或直接输入客户名称保存。</p>
            )}
            {selectedCustomerGroupId == null && customerName.trim() !== "" && (
              <p className="text-[11px] leading-4 text-zinc-400">未选择系统客户时，将按客户名称自动匹配客户主档（匹配不到则保持自由文本，不影响保存）。</p>
            )}
            <label className="block space-y-1.5 text-sm"><span className="text-zinc-600">报价标题</span><Input disabled={createQuote.isPending} value={title} onChange={event => { setTitle(event.target.value); setCreateError(""); }} placeholder="例如：企业知识库建设项目报价" maxLength={200} /></label>
            {createError && <p role="alert" className="text-sm leading-6 text-red-600">{createError}</p>}
          </div>
          <QuoteDialogFooter><Button variant="outline" className="w-full sm:w-auto" onClick={() => setPending(null)} disabled={createQuote.isPending}>返回调整</Button><Button className="w-full sm:w-auto" onClick={handleCreate} disabled={createQuote.isPending || !title.trim() || !customerName.trim()}>{createQuote.isPending && <Loader2 className="size-4 animate-spin" />}{createQuote.isPending ? "正在保存…" : "确认保存"}</Button></QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>
    </div>
    </div>
  );
}
