import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { Activity, ChevronDown, ChevronLeft, ChevronRight, Loader2, Search, Settings2, ShieldAlert, Timer, X } from "lucide-react";
import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/providers/trpc";
import { AiAuditEmptyArt, AuditStatGlyph } from "@/components/audit/AiAuditArtwork";
import { cn } from "@/lib/utils";

const CHANNEL_ACTION: Record<string, string> = {
  advice_narrative: "解释毛利与议价空间",
  optimize_note: "生成保毛利方案",
  copilot_edit: "按指令改价或答疑",
  contract_review: "审查合同条款风险",
  config_test: "验证中台连通性",
  rewrite_text: "润色对客文案",
};

const CHANNEL_LABEL: Record<string, string> = {
  quoteEstimate: "新建报价 · 需求核对与工作量",
  quoteDraft: "AI 起草报价",
  advice_narrative: "报价建议区",
  optimize_note: "保毛利方案",
  copilot_edit: "报价参谋",
  contract_review: "合同 AI 审查",
  config_test: "配置测试",
  rewrite_text: "文案润色",
};

/** 历史入口名的当前叫法：只做展示归一，不改库内快照。 */
const ORIGIN_ALIAS: Record<string, string> = {
  "FDE 报价助手": "报价参谋",
  "FDE 报价专家": "报价参谋",
  "AI 改单助手": "报价参谋",
  "报价建议": "报价建议区",
  "保毛利方案": "报价工作台 · AI 保毛利方案",
  "合同 AI 审查": "合同详情 · AI 条款审查",
  "文案润色": "报价文案润色",
  "配置测试": "AI 中台 · 连接测试",
};

const FALLBACK_LABEL: Record<string, string> = {
  config: "未配置",
  auth: "鉴权失败",
  network: "网络失败",
  timeout: "智能体超时",
  protocol: "协议异常",
  agent: "智能体执行失败",
  unknown: "未知原因",
};

const SOURCE_OPTIONS = [
  { value: "runtime", label: "真实调用" },
  { value: "test", label: "测试写入" },
  { value: "all", label: "全部记录" },
] as const;

type SourceFilter = (typeof SOURCE_OPTIONS)[number]["value"];

const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
const GUIDE_KEY = "fde:ai-audit-guide:v2";

type CallRow = {
  id: number;
  requestId: string;
  quoteId: number | null;
  contractId: number | null;
  channel: string;
  shortCode: string;
  status: string;
  fallbackKind: string | null;
  toolCount: number;
  textLength: number;
  latencyMs: number;
  createdAtMs: number;
  userId: number | null;
  username: string | null;
  originLabel: string | null;
  quoteNo: string | null;
  contractNo: string | null;
  errorBrief: string | null;
  /** 旧字段：隐私迁移后服务端固定返回 null。 */
  queryBrief: string | null;
  source: "runtime" | "test";
};

function formatTime(ms: number): string {
  const date = new Date(ms);
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatFullTime(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

function formatLatency(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function originText(row: CallRow): string {
  const raw = row.originLabel ?? CHANNEL_LABEL[row.channel] ?? "未标注入口";
  return ORIGIN_ALIAS[raw] ?? raw;
}

function latencyText(row: CallRow): string {
  // 0ms 不是“很快”，而是根本没有发出请求（开关关闭/配置缺失时直接降级）。
  return row.latencyMs > 0 ? formatLatency(row.latencyMs) : "未发起";
}

function toolText(row: CallRow): string {
  return row.toolCount > 0 ? `工具 ${row.toolCount}` : "未调用工具";
}

/** 结果说明：不依赖提问/回答正文，只讲清“这次调用实际发生了什么”。 */
function resultCaption(row: CallRow): string {
  if (row.status === "fallback") {
    const kind = row.fallbackKind ?? "unknown";
    const http = row.errorBrief?.match(/HTTP\s+(\d+)/)?.[1];
    const outcome = row.errorBrief?.split("|").at(-1);
    const outcomeLabels: Record<string, string> = {
      model_ready: "默认模型已完成",
      model_failed: "默认模型未完成",
      rules_ready: "已返回规则检查",
      user_confirmed: "用户确认切换",
      user_declined: "用户结束生成",
      choice_expired: "未选择，已结束",
    };
    const result = (outcome ? outcomeLabels[outcome] : null) ?? (kind === "timeout" ? "等待用户选择" : null);
    return [FALLBACK_LABEL[kind] ?? kind, http && `HTTP ${http}`, result].filter(Boolean).join(" · ");
  }
  if (row.channel === "quoteEstimate" && row.errorBrief === "needs_clarification") return "待补报价信息";
  if (row.channel === "quoteEstimate" && row.errorBrief === "estimate_ready") return "报价明细校验通过";
  if (row.channel === "config_test") return `连通性测试通过 · ${toolText(row)}`;
  const size = row.textLength > 0 ? `返回 ${row.textLength} 字` : "返回空正文";
  return `${size} · ${toolText(row)}`;
}

/** 页码窗口：首页/末页/当前页 ±1，中间省略。 */
function pageWindow(current: number, totalPages: number): Array<number | "..."> {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const pages: Array<number | "..."> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) pages.push("...");
  for (let page = start; page <= end; page += 1) pages.push(page);
  if (end < totalPages - 1) pages.push("...");
  pages.push(totalPages);
  return pages;
}

function AuditDetail({ row }: { row: CallRow }) {
  const documentText = row.contractNo
    ? `合同 ${row.contractNo}${row.contractId ? `（#${row.contractId}）` : ""}`
    : row.quoteNo
      ? `报价 ${row.quoteNo}${row.quoteId ? `（#${row.quoteId}）` : ""}`
      : "未关联单据";
  return (
    <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 px-4 py-3">
      <dl className="grid gap-x-6 gap-y-2 text-[11px] leading-5 sm:grid-cols-2">
        <div className="flex gap-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">请求 ID</dt>
          <dd className="min-w-0 break-all font-mono text-[10px] text-zinc-700">{row.requestId}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">渠道代码</dt>
          <dd className="min-w-0 break-all text-zinc-700">{row.channel}{row.shortCode ? ` · ${row.shortCode}` : ""}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">关联单据</dt>
          <dd className="min-w-0 break-all text-zinc-700">{documentText}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">响应规模</dt>
          <dd className="min-w-0 break-all text-zinc-700">{row.textLength > 0 ? `${row.textLength} 字` : "无返回正文"} · {toolText(row)}</dd>
        </div>
        <div className="flex gap-2 sm:col-span-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">内容留存</dt>
          <dd className="min-w-0 text-zinc-500">按隐私口径不保存提问与回答正文，只记录入口、单据、触发人、结果与规模。</dd>
        </div>
        {row.status === "fallback" && row.errorBrief && (
          <div className="flex gap-2 sm:col-span-2">
            <dt className="w-[5.5rem] shrink-0 text-zinc-400">失败原因</dt>
            <dd className="min-w-0 break-all text-red-700">{FALLBACK_LABEL[row.fallbackKind ?? "unknown"] ?? "未知原因"}{row.errorBrief ? `（${row.errorBrief}）` : ""}</dd>
          </div>
        )}
        <div className="flex gap-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">记录来源</dt>
          <dd className="min-w-0 text-zinc-700">{row.source === "test" ? "单测 / 联调写入（非真实业务）" : "真实运行调用"}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-[5.5rem] shrink-0 text-zinc-400">触发账号</dt>
          <dd className="min-w-0 break-all text-zinc-700">{row.username ?? "未记录"}{row.userId ? `（#${row.userId}）` : ""}</dd>
        </div>
      </dl>
    </div>
  );
}

export function AiAuditPanel() {
  const [channel, setChannel] = useState("all");
  const [status, setStatus] = useState<"all" | "success" | "fallback">("all");
  const [source, setSource] = useState<SourceFilter>("runtime");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [guideDismissed, setGuideDismissed] = useState(() => {
    try { return localStorage.getItem(GUIDE_KEY) === "1"; } catch { return false; }
  });

  useEffect(() => {
    const timer = setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const calls = trpc.openjiuwen.recentCalls.useQuery(
    {
      page,
      pageSize,
      source,
      ...(channel === "all" ? {} : { channel }),
      ...(status === "all" ? {} : { status }),
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    },
    { retry: false, placeholderData: keepPreviousData, refetchInterval: 30_000 },
  );
  const stats = trpc.openjiuwen.callStats.useQuery({ days: 7, source }, { retry: false, refetchInterval: 60_000 });

  const summary = useMemo(() => {
    const overall = stats.data?.overall ?? [];
    const total = overall.reduce((sum, row) => sum + row.total, 0);
    const fallback = overall.reduce((sum, row) => sum + row.fallback, 0);
    return {
      total,
      fallback,
      fallbackRate: total > 0 ? Math.round((fallback / total) * 1000) / 10 : 0,
      avgLatencyMs: stats.data?.avgLatencyMs ?? 0,
    };
  }, [stats.data]);

  const items = (calls.data?.items ?? []) as CallRow[];
  const total = calls.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const activeFilter = channel !== "all" || status !== "all" || debouncedSearch.length > 0 || source !== "runtime";
  const scopeCaption = source === "runtime" ? "真实调用（不含测试）" : source === "test" ? "测试写入（仅排障）" : "全部记录（含测试）";

  const resetFilters = () => { setChannel("all"); setStatus("all"); setSource("runtime"); setSearch(""); setPage(1); };
  const dismissGuide = () => {
    setGuideDismissed(true);
    try { localStorage.setItem(GUIDE_KEY, "1"); } catch { /* 忽略存储失败 */ }
  };
  const toggleDetail = (id: number) => {
    setExpandedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  return (
    <div className="space-y-4">

        {!guideDismissed && (
          <div className="quote-v3-rise flex flex-wrap items-start gap-3 rounded-2xl border border-red-100 bg-gradient-to-br from-white to-red-50/60 px-4 py-3.5 sm:px-5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600 ring-1 ring-red-100">
              <Activity className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-zinc-900">第一次看审计？三件事一眼就明白</p>
              <p className="mt-1 text-xs leading-5 text-zinc-500">
                每次真实调用记录入口、触发人、单据、结果与返回规模；降级行写明原因；点任意一行看请求 ID、响应规模与失败详情。默认隐藏单测写入；旧记录缺账号或单号时会明确标注「未记录 / 未关联」。
              </p>
            </div>
            <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
              <Link to="/ai-middle?tab=settings" className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700">去配置中台</Link>
              <button type="button" onClick={dismissGuide} aria-label="关闭引导" className="rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600">
                <X className="size-4" aria-hidden />
              </button>
            </div>
          </div>
        )}

        {/* 4 张统计卡：与列表同一记录范围，避免“卡片 181 条、列表 144 条”的口径错位 */}
        <section aria-label="审计总览" className="quote-v3-rise grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { key: "calls", label: "近 7 天调用", value: summary.total, caption: `近 7 天${scopeCaption}` },
            { key: "fallback", label: "降级次数", value: summary.fallback, caption: "失败自动切商汤/规则，不影响用户" },
            { key: "rate", label: "降级率", value: `${summary.fallbackRate}%`, caption: summary.fallbackRate > 20 ? "超过 20%，建议检查中台" : "整体链路稳定" },
            { key: "latency", label: "平均耗时", value: summary.total > 0 && summary.avgLatencyMs > 0 ? (summary.avgLatencyMs >= 1000 ? `${(summary.avgLatencyMs / 1000).toFixed(1)}s` : `${summary.avgLatencyMs}ms`) : "无请求", caption: "未发起请求不计入平均耗时" },
          ].map(card => (
            <div key={card.key} className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium tracking-[0.02em] text-zinc-500">{card.label}</p>
                  <p className={cn("mt-1.5 text-lg font-semibold tabular-nums", card.key === "rate" && summary.fallbackRate > 20 ? "text-red-600" : "text-zinc-900")}>{card.value}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">{card.caption}</p>
                </div>
                <AuditStatGlyph kind={card.key as "calls" | "fallback" | "rate" | "latency"} className="mt-1 hidden size-7 shrink-0 sm:block" />
              </div>
            </div>
          ))}
        </section>

        <section className="quote-v3-rise overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 bg-zinc-50/50 px-5 py-3.5">
            <div className="grid min-w-[280px] flex-1 gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_9rem_8rem_8rem]">
              <div className="relative sm:col-span-2 lg:col-span-1">
                <Search className="absolute left-3 top-2.5 size-4 text-zinc-500" aria-hidden />
                <input
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  aria-label="搜索单号、触发人或入口"
                  placeholder="搜索单号 / 触发人 / 入口"
                  maxLength={120}
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white pl-9 pr-8 text-sm outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100"
                />
                {search && (
                  <button type="button" aria-label="清空搜索" onClick={() => setSearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600">
                    <X className="size-3.5" aria-hidden />
                  </button>
                )}
              </div>
              <select aria-label="按入口筛选" value={channel} onChange={event => { setChannel(event.target.value); setPage(1); }}
                className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                <option value="all">全部入口</option>
                {Object.entries(CHANNEL_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
              <select aria-label="按结果筛选" value={status} onChange={event => { setStatus(event.target.value as typeof status); setPage(1); }}
                className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                <option value="all">全部结果</option>
                <option value="success">成功</option>
                <option value="fallback">降级</option>
              </select>
              <select aria-label="按记录范围筛选" value={source} onChange={event => { setSource(event.target.value as SourceFilter); setExpandedIds(new Set()); setPage(1); }}
                className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-700 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                {SOURCE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </div>
          </div>

          {source !== "runtime" && (
            <div className="border-b border-red-100 bg-red-50/60 px-5 py-2 text-[11px] leading-5 text-red-800">
              {source === "test"
                ? "当前只显示单测 / 联调写入（source=test），仅用于排障，不代表真实业务调用。"
                : "当前包含单测 / 联调写入（source=test）；统计卡与列表都按此范围计算，真实业务口径请切回「真实调用」。"}
            </div>
          )}

          {calls.isPending ? (
            <div className="flex justify-center py-16"><Loader2 className="size-6 animate-spin text-zinc-500" aria-hidden /></div>
          ) : calls.isError ? (
            <p role="alert" className="px-5 py-6 text-sm text-red-700">审计读取失败：{calls.error.message}</p>
          ) : total === 0 ? (
            <div className="px-4 pb-12 pt-6 text-center">
              {activeFilter ? (
                <>
                  <AiAuditEmptyArt className="mx-auto w-40 select-none" />
                  <p className="mt-1 text-sm font-medium text-zinc-800">没有匹配的调用记录</p>
                  <p className="mt-1 text-xs text-zinc-500">换个单号、触发人或入口试试，或清空筛选查看全部。</p>
                  <button type="button" onClick={resetFilters} className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50">清空筛选</button>
                </>
              ) : (
                <>
                  <AiAuditEmptyArt className="mx-auto w-72 max-w-full select-none" />
                  <p className="mt-2 text-sm font-medium text-zinc-800">还没有中台调用记录</p>
                  <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-zinc-500">启用 AI 中台后，报价建议、保毛利方案、报价参谋、合同条款审查的每次调用都会出现在这里。</p>
                  <Link to="/ai-middle?tab=settings" className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-red-700">
                    <Settings2 className="size-4" aria-hidden />去配置 AI 中台
                  </Link>
                </>
              )}
            </div>
          ) : (
            <>
            <div className="contract-stagger divide-y divide-zinc-100 md:hidden">
              {items.map(row => {
                const expanded = expandedIds.has(row.id);
                return (
                  <div key={row.id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-zinc-900">{originText(row)}</p>
                        <p className="mt-0.5 truncate text-[10px] text-zinc-400">
                          {CHANNEL_ACTION[row.channel] ?? row.channel}
                          {row.source === "test" && <span className="ml-1.5 rounded bg-zinc-100 px-1 py-0.5 text-zinc-600 ring-1 ring-zinc-200">测试</span>}
                        </p>
                      </div>
                      {row.status === "success" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-50 px-2 py-0.5 text-[10px] font-medium text-zinc-600 ring-1 ring-zinc-200">
                          <span aria-hidden className="size-1.5 rounded-full bg-zinc-400" />成功
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 ring-1 ring-red-200" title={row.errorBrief ?? undefined}>
                          <ShieldAlert className="size-2.5" aria-hidden />降级 · {FALLBACK_LABEL[row.fallbackKind ?? "unknown"] ?? row.fallbackKind}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-500">
                      <span className={row.username ? "" : "text-zinc-400"} title={row.username ? undefined : "旧版调用未携带触发人；新调用会自动记录"}>{row.username ?? "未记录触发人"}</span>
                      <span aria-hidden className="text-zinc-300">·</span>
                      <span className={cn("font-mono text-[10px]", row.contractNo || row.quoteNo ? "text-zinc-500" : "text-zinc-400")} title={row.contractNo || row.quoteNo ? undefined : "旧版调用未携带单号；新调用会从当前报价/合同带入"}>{row.contractNo ?? row.quoteNo ?? "未关联单据"}</span>
                    </div>
                    <p className={cn("mt-1.5 text-[11px] leading-5", row.status === "fallback" ? "text-red-700" : "text-zinc-500")}>
                      {resultCaption(row)}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                      <span className="tabular-nums" title={formatFullTime(row.createdAtMs)}>{formatTime(row.createdAtMs)}</span>
                      <span className="tabular-nums" title={row.latencyMs > 0 ? undefined : "未真正请求中台（开关关闭或配置缺失）"}>
                        {latencyText(row)} · {toolText(row)}
                      </span>
                    </div>
                    <button type="button" onClick={() => toggleDetail(row.id)} aria-expanded={expanded}
                      className="mt-1 inline-flex items-center gap-1 rounded text-[11px] font-medium text-zinc-500 hover:text-red-700">
                      {expanded ? "收起详情" : "查看详情"}
                      <ChevronDown className={cn("size-3 transition-transform", expanded && "rotate-180")} aria-hidden />
                    </button>
                    {expanded && <div className="mt-2"><AuditDetail row={row} /></div>}
                  </div>
                );
              })}
            </div>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[1080px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50/60 text-[11px] font-medium uppercase tracking-[0.08em] text-zinc-500">
                    <th className="px-4 py-2.5 font-medium">时间</th>
                    <th className="px-4 py-2.5 font-medium">入口</th>
                    <th className="px-4 py-2.5 font-medium">触发人</th>
                    <th className="px-4 py-2.5 font-medium">单号</th>
                    <th className="px-4 py-2.5 font-medium">结果说明</th>
                    <th className="px-4 py-2.5 font-medium">结果</th>
                    <th className="px-4 py-2.5 text-right font-medium">耗时 / 工具</th>
                    <th className="w-9 px-2 py-2.5"><span className="sr-only">详情</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {items.map(row => {
                    const expanded = expandedIds.has(row.id);
                    return [
                        <tr key={row.id} className="transition-colors hover:bg-zinc-50/80">
                          <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-zinc-500" title={formatFullTime(row.createdAtMs)}>{formatTime(row.createdAtMs)}</td>
                          <td className="px-4 py-2.5">
                            <span className="font-medium text-zinc-900">{originText(row)}</span>
                            {row.source === "test" && <span className="ml-1.5 rounded bg-zinc-100 px-1 py-0.5 text-[9px] text-zinc-600 ring-1 ring-zinc-200">测试</span>}
                            <span className="ml-1.5 text-[10px] text-zinc-400">{CHANNEL_ACTION[row.channel] ?? row.channel}</span>
                          </td>
                          <td className={cn("whitespace-nowrap px-4 py-2.5", row.username ? "text-zinc-700" : "text-zinc-400")} title={row.username ? undefined : "旧版调用未携带触发人；新调用会自动记录"}>{row.username ?? "未记录"}</td>
                          <td className={cn("whitespace-nowrap px-4 py-2.5 font-mono text-[10px]", row.contractNo || row.quoteNo ? "text-zinc-500" : "text-zinc-400")} title={row.contractNo || row.quoteNo ? undefined : "旧版调用未携带单号；新调用会从当前报价/合同带入"}>
                            {row.contractNo ?? row.quoteNo ?? "未关联单据"}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={cn("block max-w-[220px] truncate text-[11px]", row.status === "fallback" ? "text-red-700" : "text-zinc-500")} title={resultCaption(row)}>
                              {resultCaption(row)}
                            </span>
                          </td>
                          <td className="px-4 py-2.5" title={row.errorBrief ?? undefined}>
                            {row.status === "success" ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-50 px-2 py-0.5 text-[10px] font-medium text-zinc-600 ring-1 ring-zinc-200">
                                <span aria-hidden className="size-1.5 rounded-full bg-zinc-400" />成功
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 ring-1 ring-red-200">
                                <ShieldAlert className="size-2.5" aria-hidden />
                                降级 · {FALLBACK_LABEL[row.fallbackKind ?? "unknown"] ?? row.fallbackKind}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-zinc-700">
                            <span className="block" title={row.latencyMs > 0 ? undefined : "未真正请求中台（开关关闭或配置缺失）"}>{latencyText(row)}</span>
                            <span className="block text-[10px] text-zinc-400" title={row.toolCount > 0 ? `${row.toolCount} 次工具调用` : "模型直接回答，未调用工具"}>{toolText(row)}</span>
                          </td>
                          <td className="px-2 py-2.5 text-right">
                            <button type="button" onClick={() => toggleDetail(row.id)} aria-expanded={expanded} aria-label={expanded ? "收起调用详情" : "展开调用详情"}
                              className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700">
                              <ChevronDown className={cn("size-3.5 transition-transform", expanded && "rotate-180")} aria-hidden />
                            </button>
                          </td>
                        </tr>,
                        expanded ? (
                          <tr key={`${row.id}-detail`}>
                            <td colSpan={8} className="px-4 pb-3 pt-1"><AuditDetail row={row} /></td>
                          </tr>
                        ) : null,
                    ];
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}

          {total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
              <div className="flex items-center gap-2">
                <span className="tabular-nums">共 {total} 条</span>
                <select aria-label="每页条数" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); setExpandedIds(new Set()); }}
                  className="h-8 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-600 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100">
                  {PAGE_SIZE_OPTIONS.map(size => <option key={size} value={size}>{size} 条/页</option>)}
                </select>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => { setPage(current => Math.max(1, current - 1)); setExpandedIds(new Set()); }} disabled={page <= 1}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-40">
                  <ChevronLeft className="size-3.5" aria-hidden />上一页
                </button>
                {pageWindow(page, totalPages).map((value, index) =>
                  value === "..." ? (
                    <span key={`ellipsis-${index}`} className="px-1 text-zinc-400">…</span>
                  ) : (
                    <button key={value} type="button" onClick={() => { setPage(value); setExpandedIds(new Set()); }} aria-current={value === page ? "page" : undefined}
                      className={cn("h-8 min-w-8 rounded-lg px-2 text-xs tabular-nums transition-colors",
                        value === page ? "bg-zinc-900 font-medium text-white" : "border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50")}>
                      {value}
                    </button>
                  ),
                )}
                <button type="button" onClick={() => { setPage(current => Math.min(totalPages, current + 1)); setExpandedIds(new Set()); }} disabled={page >= totalPages}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-40">
                  下一页<ChevronRight className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>
          )}
        </section>

        <p className="flex items-start gap-1.5 text-[11px] leading-4 text-zinc-400">
          <Timer className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span>
            口径：默认只看真实调用，单测/联调写入单独标记；“未发起”表示没有真正请求中台（开关关闭或配置缺失），不计入平均耗时；“未调用工具”表示模型直接回答。
            单号为合同号/报价编号快照；按隐私口径不保存提问和回答正文，只记录元数据与规模。
          </span>
        </p>
    </div>
  );
}
