import { canManageModels } from "@contracts/accountRole";
import { SenseTimeSettingsCard } from "@/components/settings/SenseTimeSettingsCard";
import { PersonalSettings } from "./AccountCenter";
import { AgentAccessCard } from "@/components/settings/AgentAccessCard";
import { lazyPage } from "@/lib/lazyPage";
import { Suspense } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { BookOpen, Loader2, Plug, Settings, ShieldCheck, UserRound, Users, Wrench } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { SectionTabs, type SectionTab } from "@/components/layout/SectionTabs";

const UsersPage = lazyPage(() => import("./UserAdmin"));
const AiPage = lazyPage(() => import("./AiMiddle"));
const IconsPage = lazyPage(() => import("./IconLibrary"));

export default function SystemSettings() {
  const { user, isAdmin } = useAuth();
  const location = useLocation();
  const active = location.pathname.split("/")[2] || "personal";
  const models = canManageModels(user?.role);
  const tabs: SectionTab[] = [
    { key: "personal", label: "个人设置", href: "/system-settings/personal", icon: UserRound },
    ...(models ? [{ key: "models", label: "公共服务", href: "/system-settings/models", icon: Plug }] : []),
    ...(isAdmin ? [
      { key: "users", label: "用户管理", href: "/system-settings/users", icon: ShieldCheck },
      { key: "ai", label: "AI 中台", href: "/system-settings/ai", icon: Plug },
      { key: "tools", label: "工具", href: "/system-settings/tools", icon: Wrench },
    ] : []),
  ];
  // Preserve the existing AI page denial destination, including legacy bookmarks.
  if ((!models && active === "models") || (!isAdmin && ["ai", "users", "tools", "icons"].includes(active))) return <Navigate to="/dashboard" replace />;
  if (!tabs.some(tab => tab.key === active) && active !== "icons") return <Navigate to="/system-settings/personal" replace />;
  return <section className="min-w-0 space-y-5">
    <header className="print:hidden"><p className="mb-2 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-400">FDE · SETTINGS</p>
      <h1 className="flex items-center gap-2 text-2xl font-semibold text-zinc-900"><Settings className="h-6 w-6 text-red-600" />系统设置</h1>
      <p className="mt-2 text-sm text-zinc-500">管理个人信息与工作台设置，管理功能按现有权限开放。</p></header>
    <SectionTabs id="system" label="系统设置内容" items={tabs} active={active === "icons" ? "tools" : active} />
    <div role="tabpanel" aria-labelledby={"system-" + (active === "icons" ? "tools" : active)} className="min-w-0 rounded-xl border border-zinc-200/80 bg-white p-4 sm:p-6">
      <Suspense fallback={<p role="status" className="flex items-center gap-2 py-10 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />正在加载设置…</p>}>
        {active === "models" && models ? <div className="quote-theme min-w-0">
          {!isAdmin && <p className="mb-3 text-xs text-zinc-600">可调整已配置连接的模型与优先级。服务地址、密钥和团队总开关由管理员维护。</p>}
          <SenseTimeSettingsCard isAdmin={isAdmin} maintainer={!isAdmin} />
        </div> : active === "users" && isAdmin ? <UsersPage /> : active === "ai" && isAdmin ? <AiPage /> : active === "icons" ? <IconsPage />
          : active === "tools" ? <div className="grid gap-3 sm:grid-cols-2">
            {isAdmin && <ToolLink to="/staff" icon={Users} title="人员资源库" description="查看和维护已有人员资料" />}
            <ToolLink to="/system-settings/icons" icon={BookOpen} title="图标库" description="查看工作台使用的图标素材" />
          </div>
          : <div className="space-y-4">
            {user && <PersonalSettings key={user.id} />}
            {user && <AgentAccessCard key={user.id} />}
          </div>}
      </Suspense>
    </div>
  </section>;
}
function ToolLink({ to, icon: Icon, title, description }: { to: string; icon: typeof Users; title: string; description: string }) {
  return <Link to={to} className="flex items-start gap-3 rounded-xl border border-zinc-200 p-4 transition-shadow hover:shadow-md"><Icon className="mt-0.5 h-5 w-5 shrink-0 text-red-500" /><span><span className="block font-medium text-zinc-800">{title}</span><span className="mt-1 block text-sm text-zinc-500">{description}</span></span></Link>;
}
