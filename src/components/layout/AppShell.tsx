import { useEffect } from "react";
import { createPath, matchPath, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { LogOut, User } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { WorkspaceFrame } from "./WorkspaceFrame";
import { buildNavItems, visibleNavItemsFor } from "./appNav";
import { workspaceActivePath } from "@/lib/workspaceNavigation";

const navItems = buildNavItems();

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
  useEffect(() => { if (!isLoggedIn) navigate("/login", { replace: true }); }, [isLoggedIn, navigate]);
  const projectFlags = trpc.project.featureFlags.useQuery(undefined, { enabled: isLoggedIn, retry: false, staleTime: 5 * 60 * 1000 });
  const badge = trpc.accessRequest.pendingCount.useQuery(undefined, {
    enabled: isLoggedIn, retry: false, refetchInterval: 60_000, staleTime: 0,
  });
  const count = badge.data?.pendingCount;
  const visibleNavItems = visibleNavItemsFor(navItems, isAdmin, projectFlags.data?.projectSpace === true);
  const footer = <div className="space-y-2">
    {user && <div className="flex items-center gap-2">
      <button type="button" title="信息中心" onClick={() => navigate("/access")}
        aria-label={count ? "信息中心，待我审批 " + count + " 条" : "信息中心"}
        className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600 hover:bg-red-100">
        <User className="h-4 w-4" />
        {!!count && <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-[10px] text-white">{count > 99 ? "99+" : count}</span>}
      </button>
      <button type="button" title="个人中心" onClick={() => navigate("/account")} className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium text-zinc-700">{user.displayName || user.username}</span>
          <span className="block text-[10px] text-zinc-400">个人中心 · {isAdmin ? "管理员" : "成员"}</span></span>
      </button>
      <button title="退出登录" onClick={() => { logout(); navigate("/login"); }} className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"><LogOut className="h-4 w-4" /></button>
    </div>}
    <p className="text-[10px] text-zinc-400">内部资料 请勿外传</p>
  </div>;
  function go(path: string) {
    if (path !== "/process-recording") navigate(path);
    else if (!matchPath(path, location.pathname)) navigate(path, { state: { knowledgePackFrom: createPath(location) } });
  }
  return <WorkspaceFrame navItems={visibleNavItems} activePath={workspaceActivePath(location.pathname)} onNavigate={go}
    sidebarFooter={footer} brandSubtitle="项目交付工作台"><Outlet /></WorkspaceFrame>;
}
