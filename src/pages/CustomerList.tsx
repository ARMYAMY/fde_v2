import { useState, useMemo } from 'react';
import { Link } from 'react-router';
import { Users, Search, ArrowRight, Building2, Loader2, Plus } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { customerMasterPath } from '@/lib/customerPath';
import CustomerMasterDialog from '@/components/customer/CustomerMasterDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { PENDING_VISIT_MATERIALS } from '@contracts/visitMaterials';

export default function CustomerList() {
  const directory = trpc.customerGroup.directory.useQuery(undefined, { retry: false });
  const groups = useMemo(() => directory.data ?? [], [directory.data]);
  const [searchQuery, setSearchQuery] = useState('');
  const [industryFilter, setIndustryFilter] = useState('all');

  const industries = useMemo(() => {
    const set = new Set(groups.map(c => c.industry || '').filter(Boolean));
    return ['all', ...Array.from(set) as string[]];
  }, [groups]);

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

  if (directory.isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 text-[#ed1c24] animate-spin" />
        <span className="ml-3 text-sm text-[#71717a]">加载客户数据中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.customers} size={20} /></span>客户总览</h1>
          <p className="text-sm text-[#71717a] mt-1">查看重点方向、跟进行动和需要核对的资料。</p>
          {directory.data && <p className="mt-1 text-xs text-zinc-500">{groups.length} 个可查看客户 · {groups.reduce((total, group) => total + (group.visits?.length ?? 0), 0)} 次沟通记录</p>}
        </div>
        <CustomerMasterDialog trigger={<Button><Plus className="size-4" />新建客户</Button>} />
      </div>
      {directory.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          当前无法加载客户目录。
          <Button variant="outline" size="sm" onClick={() => void directory.refetch()} disabled={directory.isFetching}>重新加载</Button>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#a1a1aa]" />
          <Input
            placeholder="搜索客户名称、行业..."
            aria-label="搜索客户"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="pl-9 bg-white"
          />
        </div>
        <select
          value={industryFilter}
          aria-label="所属行业筛选"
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

      <div className="grid md:grid-cols-2 gap-4">
        {filtered.map(g => !g.visits ? (
          <Card key={g.id}>
            <CardContent className="p-5">
              <h3 className="break-all font-semibold">{g.name}</h3>
              <p className="text-xs text-zinc-500">客户编号 {g.id} · {g.industry || '未知行业'}</p>
              <p className="mt-3 text-sm text-zinc-600">仅可查看目录信息</p>
            </CardContent>
          </Card>
        ) : (
          <Link key={g.id} to={customerMasterPath(g.id)} className="min-w-0">
            <Card className="h-full hover:shadow-md hover:border-[#ed1c24] transition-all group">
              <CardContent className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="w-10 h-10 bg-[#18181b] rounded-lg flex items-center justify-center flex-shrink-0">
                      <Building2 className="w-5 h-5 text-white" />
                    </div>
                    <div>
                      <h3 className="break-all font-semibold text-[#18181b] group-hover:text-[#ed1c24] transition-colors">
                        {g.name}
                      </h3>
                      <p className="break-all text-xs text-[#71717a]">{g.industry}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="px-2 py-0.5 bg-red-50 text-red-600 text-xs rounded-full font-medium">
                      {g.visits.length} 次拜访
                    </span>
                    <ArrowRight className="w-4 h-4 text-[#d4d4d8] group-hover:text-[#ed1c24] transition-colors" />
                  </div>
                </div>

                <div className="mb-3 rounded-lg bg-zinc-50 p-3">
                  <p className="mb-1 text-xs font-medium text-zinc-600">最近沟通摘要</p>
                  <p className="line-clamp-2 break-words text-sm text-zinc-700">{g.latestSummary || (g.visits.length ? '暂无沟通摘要' : '已建档，尚无沟通记录')}</p>
                </div>
                {g.visits.some(visit => visit.source === PENDING_VISIT_MATERIALS) && <p className="mb-3 text-xs text-amber-700">{g.visits.filter(visit => visit.source === PENDING_VISIT_MATERIALS).length} 次沟通资料待整理</p>}

                {/* Show all visit info */}
                {g.visits.filter(v => v.visitNumber || v.meetingContext).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {g.visits
                      .filter(v => v.visitNumber || v.meetingContext)
                      .slice(0, 3).map(v => (
                        <span key={v.id} className="px-2 py-0.5 bg-amber-50 text-amber-700 text-[10px] rounded-full">
                          {v.visitNumber ? `第${v.visitNumber}次拜访${v.visitPurpose ? ` - ${v.visitPurpose}` : ''}` : v.meetingContext}
                        </span>
                      ))}
                    {g.visits.filter(v => v.visitNumber || v.meetingContext).length > 3 && <span className="text-xs text-zinc-500">更多记录请进入客户查看</span>}
                  </div>
                )}

                <div className="flex items-center justify-between pt-3 border-t border-[#f4f4f5]">
                  <span className="text-xs text-[#71717a]">最近拜访 {g.lastVisitAt?.toLocaleDateString('zh-CN') ?? '—'}</span>
                  {g.visits.length > 0 && <span className="text-[10px] text-[#a1a1aa]">
                    {g.visits.every(v => v.source === 'builtin') ? '内置' : '用户上传'}
                  </span>}
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {!directory.isError && filtered.length === 0 && (
        <div className="text-center py-12 text-[#a1a1aa]">
          <Users className="w-12 h-12 mx-auto mb-3" />
          <p>没有找到匹配的客户</p>
        </div>
      )}
    </div>
  );
}
