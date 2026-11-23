import { useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, ArrowRight, TrendingUp, Loader2, ChevronRight, Clock } from 'lucide-react';
import { GameIcon } from '@/components/icons/GameIcon';
import { presetIconSvg } from '@/components/icons/presetIcons';
import { trpc } from '@/providers/trpc';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

const COLORS = ['#ed1c24', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4'];

// Relative time helper (e.g. "3天前")
function relativeTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return null;
  const diff = Date.now() - ts;
  if (diff < 0) return '刚刚';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return minutes <= 1 ? '刚刚' : `${minutes}分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天前`;
  const months = Math.floor(days / 30);
  return `${months}个月前`;
}

export default function Dashboard() {
  const [boardMode, setBoardMode] = useState<'opportunity' | 'project'>('opportunity');
  // Fetch all data from database via tRPC
  const { data: customers, isLoading: customersLoading } = trpc.customer.list.useQuery();
  const { data: allScenarios, isLoading: scenariosLoading } = trpc.pocScenario.list.useQuery();
  const { data: allRisks, isLoading: risksLoading } = trpc.riskItem.list.useQuery();
  const { data: allFaq, isLoading: faqLoading } = trpc.faqItem.list.useQuery();
  const { data: allOpps } = trpc.aiOpportunity.list.useQuery();
  const taskStatsQuery = trpc.actionItem.myStats.useQuery();

  // Fetch active project progress for the dashboard
  const projectProgressQuery = trpc.aggregate.listActiveProjectProgress.useQuery(
    { businessType: boardMode },
    { refetchOnWindowFocus: true },
  );

  // Stages + funnel stats + quick stage assignment
  const stagesQuery = trpc.stage.list.useQuery({ stageType: boardMode });
  const funnelQuery = trpc.stage.funnelStats.useQuery({ stageType: boardMode });
  const utils = trpc.useUtils();
  const updateStage = trpc.customerGroup.setStage.useMutation({
    onSuccess: () => {
      utils.aggregate.listActiveProjectProgress.invalidate();
      utils.stage.funnelStats.invalidate();
      utils.customer.list.invalidate();
    },
  });
  // Stage filter: number = stageId, 'none' = unstaged column, null = show all
  const [stageFilter, setStageFilter] = useState<number | 'none' | null>(null);

  const isLoading = customersLoading || scenariosLoading || risksLoading || faqLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-[#ed1c24]" />
      </div>
    );
  }

  const customerList = customers || [];
  const scenarios = allScenarios || [];
  const risks = allRisks || [];
  const faq = allFaq || [];
  const opps = allOpps || [];

  // Compute stats (deduplicate customers by name)
  const uniqueCustomerNames = new Set(customerList.map(c => c.name));
  const customerCount = uniqueCustomerNames.size;
  const scenarioCount = scenarios.length;
  const highRiskCount = risks.filter(r => r.level === 'high').length;
  const faqCount = faq.length;

  // Industry distribution
  const industryMap = new Map<string, number>();
  for (const c of customerList) {
    const industry = c.industry || '未知行业';
    industryMap.set(industry, (industryMap.get(industry) || 0) + 1);
  }
  const industryData = Array.from(industryMap.entries()).map(([name, value]) => ({ name, value }));

  // Priority distribution from opportunities
  const priorityMap = new Map<string, number>();
  for (const o of opps) {
    const p = o.priority || 'P2';
    priorityMap.set(p, (priorityMap.get(p) || 0) + 1);
  }
  // Ensure all priority levels are present
  for (const p of ['P0', 'P1', 'P2', 'P3']) {
    if (!priorityMap.has(p)) priorityMap.set(p, 0);
  }
  const priorityData = Array.from(priorityMap.entries())
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // High risk items
  const highRiskItems = risks
    .filter(r => r.level === 'high')
    .slice(0, 5)
    .map(r => {
      const c = customerList.find(cust => cust.id === r.customerId);
      return { ...r, customerName: c?.name || '未知客户', customerSlug: c?.slug || '' };
    });

  // Recent customers (first 4)
  const recentCustomers = customerList.slice(0, 4);

  // P0 opportunities (from aiOpportunities, not pocScenarios which has no priority field)
  const p0Items = opps
    .filter(o => o.priority === 'P0')
    .slice(0, 5)
    .map(o => {
      const c = customerList.find(cust => cust.id === o.customerId);
      return { ...o, customerName: c?.name || '未知客户', customerSlug: c?.slug || '', industry: c?.industry || '' };
    });

  // Project progress data
  const projects = projectProgressQuery.data?.projects || [];
  const weekStart = projectProgressQuery.data?.weekStart || '';

  // Kanban grouping
  const stages = stagesQuery.data || [];
  const funnel = funnelQuery.data || [];
  const unstagedProjects = projects.filter(p => !p.stageId);
  const visibleProjects = stageFilter === null
    ? projects
    : stageFilter === 'none'
      ? unstagedProjects
      : projects.filter(p => p.stageId === stageFilter);
  const funnelTotal = funnel.reduce(
    (sum, s) => sum + ((s as { customerCount?: number; count?: number }).customerCount ?? (s as { count?: number }).count ?? 0),
    0,
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]">
            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]">
              <GameIcon svg={presetIconSvg.dashboard} size={20} />
            </span>
            FDE 工作台
          </h1>
          <p className="text-sm text-[#71717a] mt-1">客户拜访作战台 — 快速理解客户、准备话术、推进POC</p>
        </div>
        <Link
          to="/search"
          className="inline-flex items-center gap-2 px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d11420] transition-colors"
        >
          <GameIcon svg={presetIconSvg.search} size={16} />
          全局搜索
        </Link>
      </div>

      <Card className="border-red-100 bg-gradient-to-r from-white to-red-50/40">
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="w-10 h-10 rounded-lg bg-[#ed1c24]/10 text-[#ed1c24] flex items-center justify-center">
            <GameIcon svg={presetIconSvg.myTasks} size={20} />
          </div>
          <div className="flex-1">
            <p className="text-sm font-semibold text-zinc-800">我的任务概览</p>
            <div className="flex flex-wrap gap-x-5 gap-y-1 mt-1 text-xs text-zinc-600">
              <span>待处理 {taskStatsQuery.data?.totalOpen ?? 0}</span>
              <span className={(taskStatsQuery.data?.overdueCount ?? 0) > 0 ? 'text-red-600 font-medium' : ''}>
                逾期 {taskStatsQuery.data?.overdueCount ?? 0}
              </span>
              <span>今日到期 {taskStatsQuery.data?.dueTodayCount ?? 0}</span>
              <span>紧急 {taskStatsQuery.data?.highPriorityCount ?? 0}</span>
            </div>
          </div>
          <Link to="/my-tasks" className="text-sm text-[#ed1c24] hover:underline whitespace-nowrap">
            查看全部任务 →
          </Link>
        </CardContent>
      </Card>

      {/* Stats row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-[#ed1c24]/10 rounded-lg flex items-center justify-center">
                <GameIcon svg={presetIconSvg.customers} size={20} className="text-[#ed1c24]" />
              </div>
              <div>
                <p className="text-2xl font-bold text-[#18181b]">{customerCount}</p>
                <p className="text-xs text-[#71717a]">客户</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-green-50 rounded-lg flex items-center justify-center">
                <GameIcon svg={presetIconSvg.scenarios} size={20} className="text-green-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-[#18181b]">{scenarioCount}</p>
                <p className="text-xs text-[#71717a]">POC场景</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-red-50 rounded-lg flex items-center justify-center">
                <GameIcon svg={presetIconSvg.highRisk} size={20} className="text-red-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-[#18181b]">{highRiskCount}</p>
                <p className="text-xs text-[#71717a]">高风险项</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-purple-50 rounded-lg flex items-center justify-center">
                <GameIcon svg={presetIconSvg.faq} size={20} className="text-purple-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-[#18181b]">{faqCount}</p>
                <p className="text-xs text-[#71717a]">FAQ条目</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ═══ Project Progress Board (Kanban) ═══ */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <GameIcon svg={presetIconSvg.projects} size={16} />
              {boardMode === 'opportunity' ? '商机漏斗' : '项目交付'}
              {weekStart && (
                <span className="text-xs text-[#a1a1aa] ml-2">
                  本周起始：{weekStart}
                </span>
              )}
            </CardTitle>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg bg-[#f4f4f5] p-1">
                <button
                  onClick={() => { setBoardMode('opportunity'); setStageFilter(null); }}
                  className={`rounded px-3 py-1 text-xs ${boardMode === 'opportunity' ? 'bg-white text-[#18181b] shadow-sm' : 'text-[#71717a]'}`}
                >商机</button>
                <button
                  onClick={() => { setBoardMode('project'); setStageFilter(null); }}
                  className={`rounded px-3 py-1 text-xs ${boardMode === 'project' ? 'bg-white text-[#18181b] shadow-sm' : 'text-[#71717a]'}`}
                >项目</button>
              </div>
              <Link
                to="/weekly-report"
                className="text-xs text-[#ed1c24] hover:underline flex items-center gap-1"
              >查看周报 <ArrowRight className="w-3 h-3" /></Link>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {projectProgressQuery.isLoading ? (
            <div className="flex items-center gap-2 py-8 justify-center">
              <Loader2 className="w-5 h-5 text-[#ed1c24] animate-spin" />
              <span className="text-sm text-[#71717a]">加载项目进展...</span>
            </div>
          ) : projects.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-[#71717a]">暂无项目数据</p>
            </div>
          ) : (
            <>
              {/* ── Stage funnel bar ── */}
              {stages.length > 0 && (
                <div className="mb-4">
                  <div className="flex items-center gap-1 h-8 rounded-lg overflow-hidden">
                    {stages.map(s => {
                      const stat = funnel.find(f => f.stageId === s.id);
                      const count = (stat as { customerCount?: number; count?: number } | undefined)?.customerCount
                        ?? (stat as { count?: number } | undefined)?.count
                        ?? 0;
                      const active = stageFilter === s.id;
                      return (
                        <button
                          key={s.id}
                          onClick={() => setStageFilter(active ? null : s.id)}
                          title={`${s.name}：${count} 个客户（点击${active ? '取消筛选' : '筛选'}）`}
                          className={`h-full flex items-center justify-center gap-1 text-[11px] font-medium text-white transition-all min-w-[52px] px-2 ${
                            active ? 'ring-2 ring-offset-1 ring-[#18181b] opacity-100' : 'opacity-80 hover:opacity-100'
                          }`}
                          style={{
                            backgroundColor: s.color,
                            flexGrow: Math.max(count, 0.6),
                          }}
                        >
                          <span className="truncate">{s.name}</span>
                          <span className="font-bold">{count}</span>
                        </button>
                      );
                    })}
                    {/* Unstaged segment */}
                    <button
                      onClick={() => setStageFilter(stageFilter === 'none' ? null : 'none')}
                      title={`未设置阶段：${unstagedProjects.length} 个客户`}
                      className={`h-full flex items-center justify-center gap-1 text-[11px] font-medium transition-all min-w-[52px] px-2 border border-dashed border-[#cbd5e1] text-[#71717a] ${
                        stageFilter === 'none' ? 'ring-2 ring-offset-1 ring-[#18181b] bg-[#e2e8f0]' : 'bg-[#f1f5f9] hover:bg-[#e2e8f0]'
                      }`}
                      style={{ flexGrow: Math.max(unstagedProjects.length, 0.6) }}
                    >
                      <span className="truncate">未设置</span>
                      <span className="font-bold">{unstagedProjects.length}</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between mt-1.5">
                    <p className="text-[10px] text-[#a1a1aa]">
                      点击阶段可筛选下方看板 · 共 {projects.length} 个客户（{funnelTotal} 个已设置阶段）
                    </p>
                    {stageFilter !== null && (
                      <button onClick={() => setStageFilter(null)} className="text-[10px] text-[#ed1c24] hover:underline">
                        清除筛选
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* ── Kanban columns ── */}
              <div className="flex gap-4 overflow-x-auto pb-2">
                {stages
                  .filter(s => stageFilter === null || stageFilter === s.id)
                  .map(s => {
                    const columnProjects = visibleProjects.filter(p => p.stageId === s.id);
                    return (
                      <KanbanColumn
                        key={s.id}
                        title={s.name}
                        color={s.color}
                        projects={columnProjects}
                        stages={stages}
                        onAssignStage={(groupId, stageId) => updateStage.mutate({ groupId, stageId })}
                        weekStart={weekStart}
                      />
                    );
                  })}
                {/* Unstaged fallback column */}
                {(stageFilter === null || stageFilter === 'none') && (
                  <KanbanColumn
                    title="未设置阶段"
                    color="#a1a1aa"
                    projects={unstagedProjects}
                    stages={stages}
                    onAssignStage={(groupId, stageId) => updateStage.mutate({ groupId, stageId })}
                    weekStart={weekStart}
                    dashed
                  />
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Charts */}
      <div className="grid lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold"><GameIcon svg={presetIconSvg.customers} size={16} />客户行业分布</CardTitle>
          </CardHeader>
          <CardContent>
            {industryData.length === 0 ? (
              <p className="text-sm text-[#71717a] text-center py-8">暂无数据</p>
            ) : (
              <>
                <ResponsiveContainer width="100%" height={200}>
                  <PieChart>
                    <Pie
                      data={industryData}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={80}
                      paddingAngle={4}
                      dataKey="value"
                      nameKey="name"
                    >
                      {industryData.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
                <div className="flex flex-wrap gap-3 justify-center mt-2">
                  {industryData.map((item, i) => (
                    <div key={item.name} className="flex items-center gap-1.5 text-xs">
                      <div
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: COLORS[i % COLORS.length] }}
                      />
                      <span className="text-[#71717a]">{item.name}</span>
                      <span className="font-medium text-[#18181b]">({item.value})</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold"><GameIcon svg={presetIconSvg.scenarios} size={16} />场景优先级分布</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={priorityData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="value" fill="#ed1c24" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Recent customers */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <GameIcon svg={presetIconSvg.customers} size={16} />
              客户速览
            </CardTitle>
            <Link to="/customers" className="text-xs text-[#ed1c24] hover:underline flex items-center gap-1">
              查看全部 <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid md:grid-cols-2 gap-4">
            {recentCustomers.map(c => (
              <Link
                key={c.id}
                to={`/customers/${c.name}`}
                className="group p-4 rounded-lg border border-[#e4e4e7] hover:border-[#ed1c24] hover:shadow-md transition-all"
              >
                <div className="flex items-start justify-between mb-2">
                  <div>
                    <h3 className="font-semibold text-[#18181b] group-hover:text-[#ed1c24] transition-colors">
                      {c.name}
                    </h3>
                    <p className="text-xs text-[#71717a] mt-0.5">{c.industry}</p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#d4d4d8] group-hover:text-[#ed1c24] transition-colors" />
                </div>
                <p className="text-xs text-[#71717a] line-clamp-2 mb-3">{c.summary}</p>
                <div className="flex flex-wrap gap-1">
                  {c.data && typeof c.data === 'object' && Array.isArray((c.data as Record<string, unknown>).priority_poc_scenarios)
                    ? ((c.data as Record<string, unknown>).priority_poc_scenarios as Array<Record<string, string>>)
                        .slice(0, 2)
                        .map((s, i) => (
                          <span key={i} className="px-2 py-0.5 bg-[#ed1c24]/10 text-[#ed1c24] text-[10px] rounded-full">
                            {s.name || '未命名'}
                          </span>
                        ))
                    : null}
                </div>
              </Link>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* P0 Opportunities */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <GameIcon svg={presetIconSvg.scenarios} size={16} />
              P0 优先机会
            </CardTitle>
            <Link to="/scenarios" className="text-xs text-[#ed1c24] hover:underline flex items-center gap-1">
              查看全部 <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {p0Items.length === 0 ? (
              <p className="text-sm text-[#71717a]">暂无 P0 机会</p>
            ) : (
              p0Items.map((o, i) => (
                <div key={i} className="flex items-center gap-3 p-3 rounded-lg bg-[#fafafa]">
                  <span className="px-2 py-0.5 bg-red-100 text-red-700 text-xs font-bold rounded">P0</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[#18181b] truncate">{o.scenario}</p>
                    <p className="text-xs text-[#71717a]">{o.customerName} · {o.industry}</p>
                  </div>
                  <Link
                    to={`/customers/${o.customerName}`}
                    className="text-xs text-[#ed1c24] hover:underline whitespace-nowrap"
                  >
                    详情
                  </Link>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      {/* High risk alert */}
      {highRiskItems.length > 0 && (
        <Card className="border-red-200 bg-red-50/50">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold text-red-700 flex items-center gap-2">
              <GameIcon svg={presetIconSvg.highRisk} size={16} />
              高风险提醒
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {highRiskItems.map((r, i) => (
                <div key={i} className="flex items-start gap-2 text-sm">
                  <span className="text-red-500 mt-0.5">•</span>
                  <div>
                    <span className="font-medium text-[#18181b]">{r.customerName}:</span>{' '}
                    <span className="text-[#71717a]">{r.risk}</span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}


// ── Kanban Column ─────────────────────────────────────

type StageOption = { id: number; name: string; color: string };
type ProjectItem = {
  customerId: number;
  customerGroupId: number | null;
  /** 当前用户是否可修改该客户（本人创建或管理员）。 */
  canWrite: boolean;
  customerName: string;
  stageId: number | null;
  stageName: string;
  stageColor: string;
  staffCount: number;
  hasWeeklyProgress: boolean;
  lastActivityAt?: string | null;
  weeklyProgress: {
    customerDynamic: string | null;
    ourAction: string | null;
    nextPlan: string | null;
  } | null;
  nextMilestone: { title: string; date: string; status: string } | null;
  topRisk: { risk: string; level: string; category: string; mitigation: string | null } | null;
};

function KanbanColumn({
  title,
  color,
  projects,
  stages,
  onAssignStage,
  weekStart,
  dashed,
}: {
  title: string;
  color: string;
  projects: ProjectItem[];
  stages: StageOption[];
  onAssignStage: (groupId: number, stageId: number) => void;
  weekStart: string;
  dashed?: boolean;
}) {
  return (
    <div
      className={`flex-shrink-0 w-72 rounded-xl bg-[#fafafa] ${dashed ? 'border border-dashed border-[#cbd5e1]' : 'border border-[#f4f4f5]'}`}
    >
      {/* Column header */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-[#f4f4f5]">
        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
        <span className="text-sm font-semibold text-[#18181b]">{title}</span>
        <span className="text-xs text-[#a1a1aa]">({projects.length})</span>
      </div>
      {/* Cards */}
      <div className="p-2 space-y-2 max-h-[480px] overflow-y-auto">
        {projects.length === 0 ? (
          <p className="text-xs text-[#a1a1aa] text-center py-6">暂无客户</p>
        ) : (
          projects.map(project => (
            <ProjectCard
              key={project.customerId}
              project={project}
              stages={stages}
              onAssignStage={onAssignStage}
              weekStart={weekStart}
            />
          ))
        )}
      </div>
    </div>
  );
}

// ── Project Card ──────────────────────────────────────

function ProjectCard({
  project,
  stages,
  onAssignStage,
  weekStart,
}: {
  project: ProjectItem;
  stages: StageOption[];
  onAssignStage: (groupId: number, stageId: number) => void;
  weekStart: string;
}) {
  const lastActive = relativeTime(project.lastActivityAt);
  const summaryText = project.weeklyProgress
    ? project.weeklyProgress.customerDynamic || project.weeklyProgress.ourAction || project.weeklyProgress.nextPlan
    : null;

  return (
    <div className="group relative block p-3 rounded-lg border border-[#e4e4e7] bg-white hover:border-[#ed1c24] hover:shadow-md transition-all">
      <Link to={`/customers/${project.customerName}`} className="block">
        {/* Header */}
        <div className="flex items-start justify-between mb-1.5">
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-sm text-[#18181b] group-hover:text-[#ed1c24] transition-colors truncate">
              {project.customerName}
            </h3>
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              {project.hasWeeklyProgress && (
                <span
                  className="w-2 h-2 rounded-full bg-[#ed1c24] flex-shrink-0"
                  title={`本周（${weekStart} 起）有进展记录`}
                />
              )}
              {project.staffCount > 0 && (
                <span className="text-[10px] text-[#a1a1aa]">{project.staffCount}人参与</span>
              )}
              {lastActive && (
                <span className="flex items-center gap-0.5 text-[10px] text-[#a1a1aa]">
                  <Clock className="w-2.5 h-2.5" />
                  {lastActive}
                </span>
              )}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[#d4d4d8] group-hover:text-[#ed1c24] transition-colors flex-shrink-0" />
        </div>

        {/* Weekly progress summary */}
        {summaryText ? (
          <p className="text-xs text-[#3f3f46] line-clamp-2 mb-1.5">{summaryText}</p>
        ) : (
          <p className="text-[10px] text-[#a1a1aa] mb-1.5">本周暂无进展记录</p>
        )}

        {/* Milestone & risk */}
        {(project.nextMilestone || project.topRisk) && (
          <div className="pt-1.5 border-t border-[#f4f4f5] space-y-1">
            {project.nextMilestone && (
              <div className="flex items-center gap-1 text-[10px]">
                <TrendingUp className="w-3 h-3 text-[#ed1c24] flex-shrink-0" />
                <span className="text-[#3f3f46] truncate">
                  {project.nextMilestone.title} ({project.nextMilestone.date})
                </span>
              </div>
            )}
            {project.topRisk && (
              <div className="flex items-center gap-1 text-[10px]">
                <AlertTriangle className="w-3 h-3 text-red-500 flex-shrink-0" />
                <span className="text-red-600 truncate">{project.topRisk.risk}</span>
              </div>
            )}
          </div>
        )}
      </Link>

      {/* Quick stage assignment */}
      <div className="mt-2" onClick={e => e.stopPropagation()}>
        {project.canWrite ? (
          <select
            value={project.stageId ?? ''}
            onClick={e => e.stopPropagation()}
            onChange={e => {
              const val = e.target.value;
              if (val === '') return;
              if (project.customerGroupId != null) onAssignStage(project.customerGroupId, parseInt(val));
            }}
            disabled={project.customerGroupId == null}
            className="w-full px-2 py-1 text-[11px] text-[#71717a] bg-[#fafafa] border border-[#e4e4e7] rounded focus:outline-none focus:ring-1 focus:ring-[#ed1c24] cursor-pointer"
          >
            <option value="" disabled>
              {project.stageId ? '变更阶段...' : '设置阶段...'}
            </option>
            {stages.map(s => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="block w-full px-2 py-1 text-[11px] text-[#71717a] bg-[#fafafa] border border-[#e4e4e7] rounded">
            {project.stageName || '未设置阶段'}
          </span>
        )}
      </div>
    </div>
  );
}
