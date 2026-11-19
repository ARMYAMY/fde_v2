import { useState, useMemo } from 'react';
import { Link } from 'react-router';
import { Users, Search, ArrowRight, Building2, Loader2 } from 'lucide-react';
import { useApiCustomers } from '@/hooks/useApiCustomers';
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
}

export default function CustomerList() {
  const { customers, isLoading } = useApiCustomers();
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
        // Update summary from the latest visit
        if (c.createdAt > existing.visits[0].createdAt) {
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
        <Loader2 className="w-8 h-8 text-[#3b82f6] animate-spin" />
        <span className="ml-3 text-sm text-[#6b7280]">加载客户数据中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#1a2332]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.customers} size={20} /></span>客户总览</h1>
        <p className="text-sm text-[#6b7280] mt-1">团队共享客户知识库，{groups.length} 个客户（共 {customers.length} 次拜访）</p>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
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
          className="px-3 py-2 rounded-lg border border-[#e5e5e0] bg-white text-sm text-[#374151] focus:outline-none focus:ring-2 focus:ring-[#3b82f6]"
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
          <Link key={g.name} to={`/customers/${g.name}`}>
            <Card className="h-full hover:shadow-md hover:border-[#3b82f6] transition-all group">
              <CardContent className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#1a2332] rounded-lg flex items-center justify-center flex-shrink-0">
                      <Building2 className="w-5 h-5 text-white" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-[#1a2332] group-hover:text-[#3b82f6] transition-colors">
                        {g.name}
                      </h3>
                      <p className="text-xs text-[#6b7280]">{g.industry}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {g.count > 1 && (
                      <span className="px-2 py-0.5 bg-blue-50 text-blue-600 text-xs rounded-full font-medium">
                        {g.count} 次拜访
                      </span>
                    )}
                    <ArrowRight className="w-4 h-4 text-[#d1d5db] group-hover:text-[#3b82f6] transition-colors" />
                  </div>
                </div>

                <p className="text-xs text-[#6b7280] line-clamp-2 mb-3">{g.latestSummary || ''}</p>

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

                <div className="flex items-center justify-between pt-3 border-t border-[#f0f0ec]">
                  <span className="text-[10px] text-[#9ca3af]">
                    {g.visits.every(v => v.source === 'builtin') ? '内置' : '用户上传'}
                  </span>
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-12 text-[#9ca3af]">
          <Users className="w-12 h-12 mx-auto mb-3" />
          <p>没有找到匹配的客户</p>
        </div>
      )}
    </div>
  );
}
