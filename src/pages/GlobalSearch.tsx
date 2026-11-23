import { useState, useMemo, useEffect, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Search, X, FileText, Lightbulb, HelpCircle, MessageSquareQuote, AlertTriangle, Quote, UserCircle, Loader2, Sparkles, RefreshCw } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { KbAnswerCard } from '@/components/KbAnswerCard';
import { useAuth } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";

const TYPE_CONFIG: Record<string, { label: string; icon: typeof FileText; color: string }> = {
  customer: { label: '客户', icon: UserCircle, color: 'text-red-600 bg-red-50' },
  scenario: { label: 'AI场景', icon: Lightbulb, color: 'text-green-600 bg-green-50' },
  faq: { label: 'FAQ', icon: HelpCircle, color: 'text-purple-600 bg-purple-50' },
  talk_track: { label: '话术', icon: MessageSquareQuote, color: 'text-orange-600 bg-orange-50' },
  risk: { label: '风险', icon: AlertTriangle, color: 'text-red-600 bg-red-50' },
  evidence: { label: '证据', icon: Quote, color: 'text-zinc-600 bg-zinc-50' },
  pain_point: { label: '痛点', icon: AlertTriangle, color: 'text-orange-600 bg-orange-50' },
};

type SearchResult = {
  type: 'customer' | 'scenario' | 'faq' | 'talk_track' | 'risk' | 'evidence' | 'pain_point';
  title: string;
  content: string;
  customerId: string; // customer NAME (detail page navigates by name)
  customerName: string;
  extra: string;
};

type AskAnswer = {
  answer: string;
  sources: {
    id: number;
    sourceType: string;
    sourceId: number;
    customerName: string | null;
    title: string;
    excerpt: string;
    sourceUpdatedAt: number | null;
    href: string | null;
  }[];
  routeType: 'sql' | 'rag' | 'hybrid';
  degraded: boolean;
};

type SearchSnapshot = {
  mode: 'keyword' | 'ai';
  query: string;
  activeType: string;
  ask: AskAnswer | null;
};

const EMPTY_SEARCH_SNAPSHOT: SearchSnapshot = { mode: 'keyword', query: '', activeType: 'all', ask: null };

function searchSnapshotKey(userId: number | undefined) {
  return userId == null ? null : `fde:global-search:v1:${userId}`;
}

function isAskAnswer(value: unknown): value is AskAnswer {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.answer === 'string'
    && Array.isArray(candidate.sources)
    && (candidate.routeType === 'sql' || candidate.routeType === 'rag' || candidate.routeType === 'hybrid')
    && typeof candidate.degraded === 'boolean';
}

/** 只恢复展示所需的输入与上一次回答；损坏或缺失的快照退回默认状态。 */
function loadSearchSnapshot(userId: number | undefined): SearchSnapshot {
  const key = searchSnapshotKey(userId);
  if (!key) return EMPTY_SEARCH_SNAPSHOT;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null') as Partial<SearchSnapshot> | null;
    if (saved
      && (saved.mode === 'keyword' || saved.mode === 'ai')
      && typeof saved.query === 'string'
      && typeof saved.activeType === 'string') {
      return {
        mode: saved.mode,
        query: saved.query,
        activeType: saved.activeType,
        ask: isAskAnswer(saved.ask) ? saved.ask : null,
      };
    }
  } catch {
    // 无法读取快照时仍可正常搜索，不影响后续写入。
  }
  return EMPTY_SEARCH_SNAPSHOT;
}

export default function GlobalSearch() {
  const { isAdmin, user } = useAuth();
  const [snapshot] = useState(() => loadSearchSnapshot(user?.id));
  const [mode, setMode] = useState<'keyword' | 'ai'>(snapshot.mode);
  const [query, setQuery] = useState(snapshot.query);
  // 首次就是恢复后的关键词，避免返回页面后先出现 300ms 空白。
  const [debouncedQuery, setDebouncedQuery] = useState(snapshot.query.trim());
  const [activeType, setActiveType] = useState(snapshot.activeType);
  const [restoredAsk] = useState<AskAnswer | null>(snapshot.ask);
  const utils = trpc.useUtils();

  // Debounce input to avoid firing a request per keystroke
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const searchQuery = trpc.aggregate.globalSearch.useQuery(
    { query: debouncedQuery },
    { enabled: mode === 'keyword' && debouncedQuery.length > 0 },
  );
  const indexStatus = trpc.knowledgeBase.status.useQuery(undefined, {
    enabled: mode === 'ai',
    retry: false,
  });
  const askMutation = trpc.knowledgeBase.ask.useMutation();
  const rebuildMutation = trpc.knowledgeBase.rebuild.useMutation({
    onSuccess: () => utils.knowledgeBase.status.invalidate(),
  });
  const indexReady = indexStatus.data?.ready === true;
  const indexHint = indexStatus.data?.hint
    ?? (indexStatus.error ? `知识索引状态检查失败：${indexStatus.error.message}` : null);
  const showIndexNotice = indexStatus.isError || (indexStatus.data != null && !indexStatus.data.ready);

  // 按账号保存搜索状态与最近一次回答；只写 sessionStorage，绝不在恢复时重发提问。
  useEffect(() => {
    if (user?.id == null) return;
    const key = searchSnapshotKey(user.id);
    if (!key) return;
    const payload: SearchSnapshot = { mode, query, activeType, ask: askMutation.data ?? restoredAsk ?? null };
    try {
      sessionStorage.setItem(key, JSON.stringify(payload));
    } catch {
      // 存储不可用时不影响当前搜索。
    }
  }, [user?.id, mode, query, activeType, askMutation.data, restoredAsk]);

  const answer = askMutation.data ?? restoredAsk;

  const results: SearchResult[] = useMemo(() => {
    if (!searchQuery.data?.results) return [];
    return searchQuery.data.results as SearchResult[];
  }, [searchQuery.data]);

  const filteredResults = useMemo(() => {
    if (activeType === 'all') return results;
    return results.filter(r => r.type === activeType);
  }, [results, activeType]);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    results.forEach(r => {
      counts[r.type] = (counts[r.type] || 0) + 1;
    });
    return counts;
  }, [results]);

  const typeOptions = [
    { key: 'all', label: '全部' },
    { key: 'customer', label: '客户' },
    { key: 'scenario', label: '场景' },
    { key: 'faq', label: 'FAQ' },
    { key: 'talk_track', label: '话术' },
    { key: 'evidence', label: '证据' },
    { key: 'pain_point', label: '痛点' },
    { key: 'risk', label: '风险' },
  ];

  const isSearching = mode === 'keyword' && query.trim().length > 0 && (debouncedQuery !== query.trim() || searchQuery.isFetching);

  const submitQuestion = (event: FormEvent) => {
    event.preventDefault();
    const question = query.trim();
    if (mode === 'ai' && indexReady && question.length >= 2) askMutation.mutate({ query: question });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.search} size={20} /></span>全局搜索</h1>
          <p className="text-sm text-[#71717a] mt-1">关键词定位原始记录，或用自然语言提问并查看可追溯出处</p>
        </div>
        {mode === 'ai' && indexStatus.data && (
          <div className="flex items-center gap-2 text-xs text-[#71717a]">
            {indexStatus.data.ready ? (
              <>
                <span>知识片段 {indexStatus.data.totalChunks}</span>
                {(indexStatus.data.pendingSync ?? 0) > 0 && <span className="text-amber-700">待同步</span>}
              </>
            ) : (
              <span className="text-amber-700">知识索引未就绪</span>
            )}
            {isAdmin && (
              <Button
                variant="outline"
                size="sm"
                disabled={rebuildMutation.isPending}
                onClick={() => rebuildMutation.mutate()}
              >
                <RefreshCw className={`mr-1 h-3.5 w-3.5 ${rebuildMutation.isPending ? 'animate-spin' : ''}`} />
                重建索引
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="inline-flex rounded-lg border border-[#e4e4e7] bg-white p-1">
        <button
          onClick={() => setMode('keyword')}
          className={`rounded-md px-4 py-2 text-sm ${mode === 'keyword' ? 'bg-[#18181b] text-white' : 'text-[#71717a]'}`}
        >关键词搜索</button>
        <button
          onClick={() => setMode('ai')}
          className={`rounded-md px-4 py-2 text-sm ${mode === 'ai' ? 'bg-[#18181b] text-white' : 'text-[#71717a]'}`}
        >AI 问答</button>
      </div>

      {/* Search / question input */}
      <form onSubmit={submitQuestion} className="flex gap-2">
        <div className="relative flex-1">
          {mode === 'ai'
            ? <Sparkles className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#8b5cf6]" />
            : <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#a1a1aa]" />}
          <Input
            placeholder={mode === 'ai' ? '例如：哪些客户超过30天没推进？什么原因？' : '输入关键词开始搜索...'}
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="pl-12 pr-10 py-6 text-lg bg-white shadow-sm"
            autoFocus
          />
          {(isSearching || askMutation.isPending) ? (
            <Loader2 className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[#ed1c24] animate-spin" />
          ) : query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-[#a1a1aa] hover:text-[#71717a]"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
        {mode === 'ai' && (
          <Button type="submit" className="h-12 px-5" disabled={!indexReady || query.trim().length < 2 || askMutation.isPending}>提问</Button>
        )}
      </form>

      {mode === 'ai' && (
        <>
          {showIndexNotice && (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              <div className="flex min-w-0 items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">知识索引未就绪，AI 问答暂不可用</p>
                  <p className="mt-1 text-xs leading-5">{indexHint ?? '请先运行 node dist/migrate-knowledge.js 初始化知识索引。'}</p>
                  {!indexReady && <p className="mt-1 text-xs">索引就绪前不会自动调用 AI 模型，也不会返回其他客户的数据。</p>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {indexStatus.isError && (
                  <Button variant="outline" size="sm" onClick={() => indexStatus.refetch()} disabled={indexStatus.isFetching}>
                    <RefreshCw className={`mr-1 h-3.5 w-3.5 ${indexStatus.isFetching ? 'animate-spin' : ''}`} />
                    重试
                  </Button>
                )}
                {isAdmin && (
                  <Button variant="outline" size="sm" onClick={() => rebuildMutation.mutate()} disabled={rebuildMutation.isPending}>
                    <RefreshCw className={`mr-1 h-3.5 w-3.5 ${rebuildMutation.isPending ? 'animate-spin' : ''}`} />
                    重建索引
                  </Button>
                )}
              </div>
            </div>
          )}
          {rebuildMutation.data?.hint && (
            <div className={`rounded-lg p-3 text-sm ${rebuildMutation.data.success ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
              {rebuildMutation.data.hint}
            </div>
          )}
          {askMutation.error && (
            <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{askMutation.error.message}</div>
          )}
          {answer ? (
            <KbAnswerCard {...answer} />
          ) : !askMutation.isPending && (
            <div className="text-center py-12 text-[#a1a1aa]">
              <Sparkles className="w-16 h-16 mx-auto mb-4" />
              <p className="text-lg">向客户知识库提问</p>
              <p className="text-sm mt-2">回答只使用系统中的客户资料，并附带可点击的来源证据</p>
            </div>
          )}
        </>
      )}

      {mode === 'keyword' && query.trim() && (
        <>
          {/* Type filters */}
          <div className="flex flex-wrap gap-2">
            {typeOptions.map(opt => {
              const count = opt.key === 'all' ? results.length : (typeCounts[opt.key] || 0);
              return (
                <button
                  key={opt.key}
                  onClick={() => setActiveType(opt.key)}
                  className={`px-3 py-1.5 rounded-lg text-sm transition-colors ${
                    activeType === opt.key
                      ? 'bg-[#18181b] text-white'
                      : 'bg-white text-[#71717a] hover:bg-[#f4f4f5] border border-[#e4e4e7]'
                  }`}
                >
                  {opt.label}
                  {count > 0 && (
                    <span className={`ml-1.5 text-xs ${activeType === opt.key ? 'text-white/70' : 'text-[#a1a1aa]'}`}>
                      ({count})
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Results */}
          {filteredResults.length > 0 ? (
            <div className="space-y-3">
              {filteredResults.map((result, i) => {
                const config = TYPE_CONFIG[result.type] || TYPE_CONFIG.customer;
                const Icon = config.icon;
                return (
                  <Card key={i} className="hover:shadow-md transition-shadow">
                    <CardContent className="p-4">
                      <div className="flex items-start gap-3">
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${config.color}`}>
                          <Icon className="w-4.5 h-4.5" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`text-xs px-1.5 py-0.5 rounded ${config.color}`}>
                              {config.label}
                            </span>
                            {result.type !== 'customer' && result.customerName && (
                              <Link
                                to={`/customers/${result.customerName}`}
                                className="text-xs text-[#ed1c24] hover:underline"
                              >
                                {result.customerName}
                              </Link>
                            )}
                            {result.extra && (
                              <span className="text-[10px] text-[#a1a1aa]">{result.extra}</span>
                            )}
                          </div>
                          <h3 className="text-sm font-medium text-[#18181b] truncate">
                            {result.title}
                          </h3>
                          {result.content && (
                            <p className="text-xs text-[#71717a] line-clamp-2 mt-1">
                              {result.content}
                            </p>
                          )}
                        </div>
                        <Link
                          to={`/customers/${result.customerName}`}
                          className="text-xs text-[#ed1c24] hover:underline flex-shrink-0"
                        >
                          查看
                        </Link>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          ) : !isSearching && (
            <div className="text-center py-12 text-[#a1a1aa]">
              <Search className="w-12 h-12 mx-auto mb-3" />
              <p>没有找到匹配的结果</p>
              <p className="text-xs mt-1">试试其他关键词</p>
            </div>
          )}
        </>
      )}

      {mode === 'keyword' && !query.trim() && (
        <div className="text-center py-12 text-[#a1a1aa]">
          <Search className="w-16 h-16 mx-auto mb-4" />
          <p className="text-lg">输入关键词开始搜索</p>
          <p className="text-sm mt-2">支持搜索客户名称、AI场景、话术、FAQ、风险、证据等内容</p>
        </div>
      )}
    </div>
  );
}
