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
  Shield,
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
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';

const navItems = [
  { path: '/dashboard', label: '工作台', icon: LayoutDashboard },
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
    <div className="min-h-screen bg-[#f5f5f0] flex">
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
          'fixed lg:sticky top-0 left-0 z-50 h-screen w-64 bg-[#1a2332] text-white flex flex-col transition-transform duration-200 ease-in-out',
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        {/* Logo */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-[#3b82f6] rounded-lg flex items-center justify-center">
              <Shield className="w-4 h-4 text-white" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-wide">AI FDE</h1>
              <p className="text-[10px] text-white/50">客户培训作战台</p>
            </div>
          </div>
          <button
            className="lg:hidden text-white/70 hover:text-white"
            onClick={() => setSidebarOpen(false)}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Nav */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map(item => (
            <NavLink
              key={item.path}
              to={item.path}
              onClick={() => setSidebarOpen(false)}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors',
                isActive(item.path)
                  ? 'bg-[#3b82f6]/20 text-[#60a5fa] font-medium'
                  : 'text-white/60 hover:text-white hover:bg-white/5'
              )}
            >
              <item.icon className="w-4.5 h-4.5 flex-shrink-0" />
              <span>{item.label}</span>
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
                  ? 'bg-[#3b82f6]/20 text-[#60a5fa] font-medium'
                  : 'text-white/60 hover:text-white hover:bg-white/5'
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

          <div className="pt-4 mt-4 border-t border-white/10">
            <p className="px-3 text-[10px] text-white/30 uppercase tracking-wider mb-2">
              客户快速访问
            </p>
            {customersQuery.isLoading ? (
              <div className="px-3 py-2 flex items-center gap-2 text-white/30">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="text-xs">加载中...</span>
              </div>
            ) : customers.length === 0 ? (
              <p className="px-3 text-xs text-white/20">暂无客户</p>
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
                        ? 'bg-[#3b82f6]/20 text-[#60a5fa]'
                        : 'text-white/50 hover:text-white hover:bg-white/5'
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
        <div className="px-4 py-3 border-t border-white/10 space-y-2">
          {isLoggedIn && user ? (
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 bg-[#3b82f6]/30 rounded-full flex items-center justify-center">
                <User className="w-3.5 h-3.5 text-white/70" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs text-white/80 truncate">{user.displayName || user.username}</p>
                <p className="text-[10px] text-white/40">{user.role === 'admin' ? '管理员' : '成员'}</p>
              </div>
              <button
                onClick={() => { logout(); navigate('/login'); }}
                className="p-1.5 rounded hover:bg-white/10 text-white/40 hover:text-white/70 transition-colors"
                title="退出登录"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => navigate('/login')}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 text-white/70 text-xs hover:bg-white/20 hover:text-white transition-colors"
            >
              <User className="w-3.5 h-3.5" />
              登录
            </button>
          )}
          <p className="text-[10px] text-white/30">内部资料 请勿外传</p>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar */}
        <header className="sticky top-0 z-30 bg-[#f5f5f0]/80 backdrop-blur-sm border-b border-[#e5e5e0]">
          <div className="flex items-center gap-3 px-4 py-3">
            <button
              className="lg:hidden p-1.5 rounded-lg hover:bg-black/5 text-[#1a2332]"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex-1" />
            <div className="text-xs text-[#6b7280]">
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
