import { useState, useMemo, useEffect } from 'react';
import { Link } from 'react-router';
import { Search, X, FileText, Lightbulb, HelpCircle, MessageSquareQuote, AlertTriangle, Quote, UserCircle, Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { trpc } from '@/providers/trpc';

const TYPE_CONFIG: Record<string, { label: string; icon: typeof FileText; color: string }> = {
  customer: { label: '客户', icon: UserCircle, color: 'text-blue-600 bg-blue-50' },
  scenario: { label: 'AI场景', icon: Lightbulb, color: 'text-green-600 bg-green-50' },
  faq: { label: 'FAQ', icon: HelpCircle, color: 'text-purple-600 bg-purple-50' },
  talk_track: { label: '话术', icon: MessageSquareQuote, color: 'text-orange-600 bg-orange-50' },
  risk: { label: '风险', icon: AlertTriangle, color: 'text-red-600 bg-red-50' },
  evidence: { label: '证据', icon: Quote, color: 'text-gray-600 bg-gray-50' },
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

export default function GlobalSearch() {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeType, setActiveType] = useState('all');

  // Debounce input to avoid firing a request per keystroke
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const searchQuery = trpc.aggregate.globalSearch.useQuery(
    { query: debouncedQuery },
    { enabled: debouncedQuery.length > 0 },
  );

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

  const isSearching = query.trim().length > 0 && (debouncedQuery !== query.trim() || searchQuery.isFetching);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#1a2332]">全局搜索</h1>
        <p className="text-sm text-[#6b7280] mt-1">搜索客户、场景、话术、FAQ、风险、证据（覆盖数据库全部客户）</p>
      </div>

      {/* Search input */}
      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#9ca3af]" />
        <Input
          placeholder="输入关键词开始搜索..."
          value={query}
          onChange={e => setQuery(e.target.value)}
          className="pl-12 pr-10 py-6 text-lg bg-white shadow-sm"
          autoFocus
        />
        {isSearching ? (
          <Loader2 className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[#3b82f6] animate-spin" />
        ) : query && (
          <button
            onClick={() => setQuery('')}
            className="absolute right-4 top-1/2 -translate-y-1/2 text-[#9ca3af] hover:text-[#6b7280]"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {query.trim() && (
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
                      ? 'bg-[#1a2332] text-white'
                      : 'bg-white text-[#6b7280] hover:bg-[#f0f0ec] border border-[#e5e5e0]'
                  }`}
                >
                  {opt.label}
                  {count > 0 && (
                    <span className={`ml-1.5 text-xs ${activeType === opt.key ? 'text-white/70' : 'text-[#9ca3af]'}`}>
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
                                className="text-xs text-[#3b82f6] hover:underline"
                              >
                                {result.customerName}
                              </Link>
                            )}
                            {result.extra && (
                              <span className="text-[10px] text-[#9ca3af]">{result.extra}</span>
                            )}
                          </div>
                          <h3 className="text-sm font-medium text-[#1a2332] truncate">
                            {result.title}
                          </h3>
                          {result.content && (
                            <p className="text-xs text-[#6b7280] line-clamp-2 mt-1">
                              {result.content}
                            </p>
                          )}
                        </div>
                        <Link
                          to={`/customers/${result.customerName}`}
                          className="text-xs text-[#3b82f6] hover:underline flex-shrink-0"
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
            <div className="text-center py-12 text-[#9ca3af]">
              <Search className="w-12 h-12 mx-auto mb-3" />
              <p>没有找到匹配的结果</p>
              <p className="text-xs mt-1">试试其他关键词</p>
            </div>
          )}
        </>
      )}

      {!query.trim() && (
        <div className="text-center py-12 text-[#9ca3af]">
          <Search className="w-16 h-16 mx-auto mb-4" />
          <p className="text-lg">输入关键词开始搜索</p>
          <p className="text-sm mt-2">支持搜索客户名称、AI场景、话术、FAQ、风险、证据等内容</p>
        </div>
      )}
    </div>
  );
}
