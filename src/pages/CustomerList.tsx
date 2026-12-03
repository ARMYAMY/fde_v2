import { useState, useMemo } from 'react';
import { Link } from 'react-router';
import { Users, Search, ArrowRight, Building2, Loader2 } from 'lucide-react';
import { useApiCustomers } from '@/hooks/useApiCustomers';
import { PENDING_VISIT_MATERIALS } from '@contracts/visitMaterials';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";

interface CustomerGroup {
  name: string;
  industry: string | null;
  count: number;
  visits: { slug: string; meetingContext: string | null; visitNumber: number | null; visitPurpose: string | null; createdAt: Date; source: string }[];
  latestSummary: string | null;
  firstConfirmedAt: Date | null;
}

export default function CustomerList() {
  const { customers, isLoading, isError } = useApiCustomers();
  const [searchQuery, setSearchQuery] = useState('');
  const [industryFilter, setIndustryFilter] = useState('all');

  const industries = useMemo(() => {
    const set = new Set(customers.map(c => c.industry || '').filter(Boolean));
    return ['all', ...Array.from(set) as string[]];
  }, [customers]);

  // Group customers by name
  const groups = useMemo(() => {
    const map = new Map<string, CustomerGroup>();
    for (const c of customers) {
      const existing = map.get(c.name);
      if (existing) {
        existing.count += 1;
        existing.visits.push({
          slug: c.slug,
          meetingContext: c.meetingContext,
          visitNumber: c.visitNumber,
          visitPurpose: c.visitPurpose,
          createdAt: c.createdAt,
          source: c.source,
        });
        if (c.source !== PENDING_VISIT_MATERIALS &&
            (!existing.firstConfirmedAt || c.createdAt > existing.firstConfirmedAt)) {
          if (!existing.firstConfirmedAt) {
            existing.industry = c.industry;
            existing.firstConfirmedAt = c.createdAt;
          }
          existing.latestSummary = c.summary;
        }
      } else {
        map.set(c.name, {
          name: c.name,
          industry: c.industry,
          count: 1,
          visits: [{
            slug: c.slug,
            meetingContext: c.meetingContext,
            visitNumber: c.visitNumber,
            visitPurpose: c.visitPurpose,
            createdAt: c.createdAt,
            source: c.source,
          }],
          latestSummary: c.summary,
          firstConfirmedAt: c.source === PENDING_VISIT_MATERIALS ? null : c.createdAt,
        });
      }
    }
    return Array.from(map.values());
  }, [customers]);

  const filtered = useMemo(() => {
    return groups.filter(g => {
      const matchSearch = !searchQuery ||
        g.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (g.industry || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (g.latestSummary || '').toLowerCase().includes(searchQuery.toLowerCase());
      const matchIndustry = industryFilter === 'all' || g.industry === industryFilter;
      return matchSearch && matchIndustry;
    });
  }, [groups, searchQuery, industryFilter]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 text-[#ed1c24] animate-spin" />
        <span className="ml-3 text-sm text-[#71717a]">加载客户数据中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.customers} size={20} /></span>客户总览</h1>
        <p className="text-sm text-[#71717a] mt-1">团队共享客户知识库，{groups.length} 个客户（共 {customers.length} 次拜访）</p>
        {isError && (
          <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            客户接口暂不可用，当前显示本机缓存数据，可能已过期。请恢复网络后刷新再核对。
          </p>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#a1a1aa]" />
          <Input
            placeholder="搜索客户名称、行业..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="pl-9 bg-white"
          />
        </div>
        <select
          value={industryFilter}
          onChange={e => setIndustryFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
        >
          {industries.map(i => (
            <option key={i} value={i}>
              {i === 'all' ? '全部行业' : i}
            </option>
          ))}
        </select>
      </div>

      {/* Customer cards - grouped by name */}
      <div className="grid md:grid-cols-2 gap-4">
        {filtered.map(g => (
          <Link key={g.name} to={`/customers/${encodeURIComponent(g.name)}`}>
            <Card className="h-full hover:shadow-md hover:border-[#ed1c24] transition-all group">
              <CardContent className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#18181b] rounded-lg flex items-center justify-center flex-shrink-0">
                      <Building2 className="w-5 h-5 text-white" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-[#18181b] group-hover:text-[#ed1c24] transition-colors">
                        {g.name}
                      </h3>
                      <p className="text-xs text-[#71717a]">{g.industry}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {g.count > 1 && (
                      <span className="px-2 py-0.5 bg-red-50 text-red-600 text-xs rounded-full font-medium">
                        {g.count} 次拜访
                      </span>
                    )}
                    <ArrowRight className="w-4 h-4 text-[#d4d4d8] group-hover:text-[#ed1c24] transition-colors" />
                  </div>
                </div>

                <p className="text-xs text-[#71717a] line-clamp-2 mb-3">{g.latestSummary || ''}</p>

                {/* Show all visit info */}
                {g.visits.filter(v => v.visitNumber || v.meetingContext).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {g.visits
                      .filter(v => v.visitNumber || v.meetingContext)
                      .map((v, i) => (
                        <span key={i} className="px-2 py-0.5 bg-amber-50 text-amber-700 text-[10px] rounded-full">
                          {v.visitNumber ? `第${v.visitNumber}次拜访${v.visitPurpose ? ` - ${v.visitPurpose}` : ''}` : v.meetingContext}
                        </span>
                      ))}
                  </div>
                )}

                <div className="flex items-center justify-between pt-3 border-t border-[#f4f4f5]">
                  <span className="text-[10px] text-[#a1a1aa]">
                    {g.visits.every(v => v.source === 'builtin') ? '内置' : '用户上传'}
                  </span>
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-12 text-[#a1a1aa]">
          <Users className="w-12 h-12 mx-auto mb-3" />
          <p>没有找到匹配的客户</p>
        </div>
      )}
    </div>
  );
}
