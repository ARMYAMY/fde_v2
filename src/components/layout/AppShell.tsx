import { useEffect, useState } from 'react';
import { Outlet, NavLink, useLocation, useNavigate } from 'react-router';
import {
  LayoutDashboard,
  Users,
  MessageSquareQuote,
  HelpCircle,
  Lightbulb,
  Search,
  Menu,
  X,
  ChevronRight,
  Briefcase,
  Mic,
  Settings,
  LogOut,
  User,
  Loader2,
  BarChart3,
  UserCircle,
  ShieldCheck,
  ListChecks,
  FolderKanban,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';

const navItems = [
  { path: '/dashboard', label: '工作台', icon: LayoutDashboard },
  { path: '/projects', label: '项目', icon: FolderKanban, projectFeature: true },
  { path: '/my-tasks', label: '我的任务', icon: ListChecks },
  { path: '/weekly-report', label: '周报', icon: BarChart3 },
  { path: '/customers', label: '客户总览', icon: Users },
  { path: '/staff', label: '人员资源库', icon: UserCircle },
  { path: '/scenarios', label: '场景机会库', icon: Lightbulb },
  { path: '/talk-tracks', label: '话术库', icon: MessageSquareQuote },
  { path: '/faq', label: 'FAQ中心', icon: HelpCircle },
  { path: '/search', label: '全局搜索', icon: Search },
  { path: '/process-recording', label: '知识包生成', icon: Mic },
  { path: '/settings', label: 'API设置', icon: Settings },
];

const adminNavItem = { path: '/user-admin', label: '用户管理', icon: ShieldCheck };

export default function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isLoggedIn, isAdmin, logout } = useAuth();

  // 登录守卫：未登录一律跳登录页
  useEffect(() => {
    if (!isLoggedIn) {
      navigate('/login', { replace: true });
    }
  }, [isLoggedIn, navigate]);

  // 管理员：轮询待审批数量（角标）
  const pendingCountQuery = trpc.userAdmin.pendingCount.useQuery(undefined, {
    enabled: isAdmin,
    refetchInterval: 30000,
    retry: false,
  });
  const pendingCount = pendingCountQuery.data?.count ?? 0;
  const taskStatsQuery = trpc.actionItem.myStats.useQuery(undefined, {
    enabled: isLoggedIn,
    refetchInterval: 30000,
    retry: false,
  });
  const activeTaskCount = taskStatsQuery.data?.totalOpen ?? 0;
  const projectFlagsQuery = trpc.project.featureFlags.useQuery(undefined, {
    enabled: isLoggedIn,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
  const visibleNavItems = navItems.filter(
    item => !item.projectFeature || projectFlagsQuery.data?.projectSpace === true,
  );

  // Fetch customers for quick access sidebar
  const customersQuery = trpc.customer.list.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: true,
  });
  const customers = customersQuery.data || [];

  const isActive = (path: string) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  };

  return (
    <div className="min-h-screen bg-[#f5f6fa] flex">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          'fixed lg:sticky top-0 left-0 z-50 h-screen w-64 bg-white text-slate-700 border-r border-slate-200 flex flex-col transition-transform duration-200 ease-in-out',
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        {/* Logo */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="神州鲲泰" className="h-8 w-auto object-contain" />
            <div>
              <h1 className="text-sm font-bold tracking-wide text-slate-800">AI FDE</h1>
              <p className="text-[10px] text-slate-400">客户培训作战台</p>
            </div>
          </div>
          <button
            className="lg:hidden text-slate-400 hover:text-slate-600"
            onClick={() => setSidebarOpen(false)}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Nav */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {visibleNavItems.map(item => (
            <NavLink
              key={item.path}
              to={item.path}
              onClick={() => setSidebarOpen(false)}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors',
                isActive(item.path)
                  ? 'bg-[#ed1c24]/10 text-[#ed1c24] font-medium'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
              )}
            >
              <item.icon className="w-4.5 h-4.5 flex-shrink-0" />
              <span>{item.label}</span>
              {item.path === '/my-tasks' && activeTaskCount > 0 && (
                <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-medium flex items-center justify-center">
                  {activeTaskCount > 99 ? '99+' : activeTaskCount}
                </span>
              )}
              {isActive(item.path) && <ChevronRight className="w-3.5 h-3.5 ml-auto" />}
            </NavLink>
          ))}

          {isAdmin && (
            <NavLink
              to={adminNavItem.path}
              onClick={() => setSidebarOpen(false)}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors',
                isActive(adminNavItem.path)
                  ? 'bg-[#ed1c24]/10 text-[#ed1c24] font-medium'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
              )}
            >
              <ShieldCheck className="w-4.5 h-4.5 flex-shrink-0" />
              <span>{adminNavItem.label}</span>
              {pendingCount > 0 && (
                <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-medium flex items-center justify-center">
                  {pendingCount}
                </span>
              )}
              {pendingCount === 0 && isActive(adminNavItem.path) && (
                <ChevronRight className="w-3.5 h-3.5 ml-auto" />
              )}
            </NavLink>
          )}

          <div className="pt-4 mt-4 border-t border-slate-100">
            <p className="px-3 text-[10px] text-slate-400 uppercase tracking-wider mb-2">
              客户快速访问
            </p>
            {customersQuery.isLoading ? (
              <div className="px-3 py-2 flex items-center gap-2 text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="text-xs">加载中...</span>
              </div>
            ) : customers.length === 0 ? (
              <p className="px-3 text-xs text-slate-400">暂无客户</p>
            ) : (
              // Deduplicate by name, show unique customer names only
              (() => {
                const seen = new Set<string>();
                const unique = customers.filter(c => {
                  if (seen.has(c.name)) return false;
                  seen.add(c.name);
                  return true;
                });
                return unique.map(c => (
                  <NavLink
                    key={c.name}
                    to={`/customers/${c.name}`}
                    onClick={() => setSidebarOpen(false)}
                    className={cn(
                      'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
                      location.pathname === `/customers/${c.name}`
                        ? 'bg-[#ed1c24]/10 text-[#ed1c24]'
                        : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                    )}
                  >
                    <Briefcase className="w-4 h-4 flex-shrink-0" />
                    <span className="truncate">{c.name}</span>
                  </NavLink>
                ));
              })()
            )}
          </div>
        </nav>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-100 space-y-2">
          {isLoggedIn && user ? (
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 bg-[#ed1c24]/10 rounded-full flex items-center justify-center">
                <User className="w-3.5 h-3.5 text-[#ed1c24]" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs text-slate-700 truncate">{user.displayName || user.username}</p>
                <p className="text-[10px] text-slate-400">{user.role === 'admin' ? '管理员' : '成员'}</p>
              </div>
              <button
                onClick={() => { logout(); navigate('/login'); }}
                className="p-1.5 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors"
                title="退出登录"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => navigate('/login')}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 text-slate-500 text-xs hover:bg-slate-200 hover:text-slate-700 transition-colors"
            >
              <User className="w-3.5 h-3.5" />
              登录
            </button>
          )}
          <p className="text-[10px] text-slate-400">内部资料 请勿外传</p>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar */}
        <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-sm border-b border-slate-200">
          <div className="flex items-center gap-3 px-4 py-3">
            <button
              className="lg:hidden p-1.5 rounded-lg hover:bg-black/5 text-slate-700"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex-1" />
            <div className="text-xs text-slate-500">
              {new Date().toLocaleDateString('zh-CN', {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                weekday: 'long',
              })}
            </div>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
