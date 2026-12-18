import { lazyPage } from "@/lib/lazyPage";
import { Suspense } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { ClipboardCheck, FileBarChart, Loader2, Plus, Search, UserRound, Users } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { SectionTabs, type SectionTab } from "@/components/layout/SectionTabs";
import { useProjectSessionSync } from "@/components/project/fusion/catalog";
import { WorkbenchOverview } from "@/components/workbench/WorkbenchOverview";

const TasksPage = lazyPage(() => import("./MyTasks"));
const ReportPage = lazyPage(() => import("./WeeklyReport"));
const tabs: SectionTab[] = [
  { key: "personal", label: "个人视图", href: "/dashboard/personal", icon: UserRound },
  { key: "team", label: "团队视图", href: "/dashboard/team", icon: Users },
  { key: "tasks", label: "我的任务", href: "/dashboard/tasks", icon: ClipboardCheck },
  { key: "report", label: "周报", href: "/dashboard/report", icon: FileBarChart },
];

export default function Dashboard() {
  useProjectSessionSync();
  const { user, isAdmin } = useAuth();
  const location = useLocation();
  const active = location.pathname.split("/")[2] || (isAdmin ? "team" : "personal");
  if (!tabs.some(tab => tab.key === active)) return <Navigate to="/dashboard" replace />;
  const title = active === "personal" ? "我的工作台" : active === "team" ? "团队工作台" : "工作台";
  return <section className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-start justify-between gap-4 print:hidden">
      <div><p className="mb-2 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-400">FDE · WORKSPACE</p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-[28px]">{title}</h1>
        <p className="mt-2 text-sm text-zinc-500">{user?.displayName || user?.username}，在这里查看项目、跟进任务和整理每周进展。</p></div>
      <div className="flex flex-wrap gap-2">
        <Link to="/library/search" className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2.5 text-sm text-zinc-600 shadow-sm hover:bg-zinc-50"><Search className="h-4 w-4" />查找知识</Link>
        <Link to="/process-recording" className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-red-700"><Plus className="h-4 w-4" />生成知识包</Link>
      </div>
    </header>
    <SectionTabs id="workbench" label="工作台视图" items={tabs} active={active} />
    <div role="tabpanel" aria-labelledby={"workbench-" + active} className="min-w-0">
      <Suspense fallback={<p role="status" className="flex items-center gap-2 py-12 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />正在加载…</p>}>
        {active === "tasks" ? <TasksPage /> : active === "report" ? <ReportPage /> : <WorkbenchOverview key={active} mine={active === "personal"} />}
      </Suspense>
    </div>
  </section>;
}
