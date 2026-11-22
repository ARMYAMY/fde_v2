import { useEffect } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { Briefcase, Loader2, LogOut, User } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import { MOSAIC_ASSET_CENTER_URL } from '@/config/externalApps';
import { GameIcon } from '@/components/icons/GameIcon';
import { presetIconSvg } from '@/components/icons/presetIcons';
import { WorkspaceFrame, type WorkspaceFrameNavItem } from './WorkspaceFrame';

/** 导航图标：与 lucide 图标同接口（只接收 className），颜色继承导航项文字色。 */
function navGlyph(svg: string) {
  return function NavGlyph({ className }: { className?: string }) {
    return <GameIcon svg={svg} size={18} className={className} />;
  };
}

const navItems: Array<WorkspaceFrameNavItem & { projectFeature?: boolean }> = [
  { path: '/dashboard', label: '工作台', icon: navGlyph(presetIconSvg.dashboard) },
  { path: '/projects', label: '项目', icon: navGlyph(presetIconSvg.projects), projectFeature: true },
  { path: '/quotes', label: '报价', icon: navGlyph(presetIconSvg.quotes) },
  { path: '/contracts', label: '合同', icon: navGlyph(presetIconSvg.contracts) },
  { path: '/my-tasks', label: '我的任务', icon: navGlyph(presetIconSvg.myTasks) },
  { path: '/assets', label: '资产中心', icon: navGlyph(presetIconSvg.assets), externalUrl: MOSAIC_ASSET_CENTER_URL, externalLabel: '外部应用' },
  { path: '/weekly-report', label: '周报', icon: navGlyph(presetIconSvg.weeklyReport) },
  { path: '/customers', label: '客户总览', icon: navGlyph(presetIconSvg.customers) },
  { path: '/staff', label: '人员资源库', icon: navGlyph(presetIconSvg.staff) },
  { path: '/scenarios', label: '场景机会库', icon: navGlyph(presetIconSvg.scenarios) },
  { path: '/talk-tracks', label: '话术库', icon: navGlyph(presetIconSvg.talkTracks) },
  { path: '/faq', label: 'FAQ中心', icon: navGlyph(presetIconSvg.faq) },
  { path: '/search', label: '全局搜索', icon: navGlyph(presetIconSvg.search) },
  { path: '/process-recording', label: '知识包生成', icon: navGlyph(presetIconSvg.knowledgePack) },
  { path: '/icons', label: '图标库', icon: navGlyph(presetIconSvg.iconLibrary) },
];

export default function AppShell() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.passwordChangeOnly) return <Navigate to="/account" replace />;
  return <WorkspaceShell />;
}

function WorkspaceShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isLoggedIn, isAdmin, logout } = useAuth();

  useEffect(() => {
    if (!isLoggedIn) navigate('/login', { replace: true });
  }, [isLoggedIn, navigate]);

  const pendingCountQuery = trpc.userAdmin.pendingCount.useQuery(undefined, { enabled: isAdmin, refetchInterval: 30000, retry: false });
  const taskStatsQuery = trpc.actionItem.myStats.useQuery(undefined, { enabled: isLoggedIn, refetchInterval: 30000, retry: false });
  const projectFlagsQuery = trpc.project.featureFlags.useQuery(undefined, { enabled: isLoggedIn, retry: false, staleTime: 5 * 60 * 1000 });
  const customersQuery = trpc.customer.list.useQuery(undefined, { retry: false, refetchOnWindowFocus: true });

  const visibleNavItems: WorkspaceFrameNavItem[] = navItems
    .filter(item => !item.projectFeature || projectFlagsQuery.data?.projectSpace === true)
    .map(item => ({ ...item, badge: item.path === '/my-tasks' ? taskStatsQuery.data?.totalOpen ?? 0 : undefined }));
  if (isAdmin) {
    visibleNavItems.push({ path: '/user-admin', label: '用户管理', icon: navGlyph(presetIconSvg.userAdmin), badge: pendingCountQuery.data?.count ?? 0 });
    visibleNavItems.push({ path: '/ai-middle', label: 'AI 中台', icon: navGlyph(presetIconSvg.aiMiddle) });
  }

  const seen = new Set<string>();
  const uniqueCustomers = (customersQuery.data ?? []).filter(customer => {
    if (seen.has(customer.name)) return false;
    seen.add(customer.name);
    return true;
  });

  const sidebarExtra = <div className="mt-4 border-t border-slate-100 pt-4">
    <p className="mb-2 px-3 text-[10px] uppercase tracking-wider text-slate-400">客户快速访问</p>
    {customersQuery.isLoading ? <div className="flex items-center gap-2 px-3 py-2 text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /><span className="text-xs">加载中...</span></div>
      : uniqueCustomers.length === 0 ? <p className="px-3 text-xs text-slate-400">暂无客户</p>
        : uniqueCustomers.map(customer => <button key={customer.name} onClick={() => navigate(`/customers/${customer.name}`)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${location.pathname === `/customers/${customer.name}` ? 'bg-[#ed1c24]/10 text-[#ed1c24]' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`}><Briefcase className="h-4 w-4 shrink-0" /><span className="truncate">{customer.name}</span></button>)}
  </div>;

  const sidebarFooter = <div className="space-y-2">
    {isLoggedIn && user ? <div className="flex items-center gap-2"><button type="button" title="个人中心" onClick={() => navigate('/account')} className="flex min-w-0 flex-1 items-center gap-2 text-left"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#ed1c24]/10"><User className="h-3.5 w-3.5 text-[#ed1c24]" /></span><div className="min-w-0 flex-1"><p className="truncate text-xs text-slate-700">{user.displayName || user.username}</p><p className="text-[10px] text-slate-400">个人中心 · {user.role === 'admin' ? '管理员' : '成员'}</p></div></button><button onClick={() => { logout(); navigate('/login'); }} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600" title="退出登录"><LogOut className="h-3.5 w-3.5" /></button></div>
      : <button onClick={() => navigate('/login')} className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-500 hover:bg-slate-200 hover:text-slate-700"><User className="h-3.5 w-3.5" />登录</button>}
    <p className="text-[10px] text-slate-400">内部资料 请勿外传</p>
  </div>;

  return <WorkspaceFrame navItems={visibleNavItems} activePath={location.pathname} onNavigate={navigate} sidebarExtra={sidebarExtra} sidebarFooter={sidebarFooter}><Outlet /></WorkspaceFrame>;
}
