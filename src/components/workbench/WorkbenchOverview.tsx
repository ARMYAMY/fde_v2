import { lazyPage } from "@/lib/lazyPage";
import { Suspense, useState } from "react";
import { Link } from "react-router";
import { AlertCircle, ArrowUpRight, Briefcase, ClipboardCheck, FolderKanban, Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { useProjectCatalog, type ProjectDetail, statusNames } from "@/components/project/fusion/catalog";

import { TeamStageBoard } from "./TeamStageBoard";

const CustomerAnalytics = lazyPage(() => import("./CustomerAnalytics"));
const statusLabels = { all: "全部", active: "未结项", completed: "已结项" } as const;
type Filter = keyof typeof statusLabels;

export function WorkbenchOverview({ mine }: { mine: boolean }) {
  const { user } = useAuth();
  const [filter, setFilter] = useState<Filter>("all");
  const [analytics, setAnalytics] = useState(false);
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const catalog = useProjectCatalog(user?.id, flags.data?.projectSpace === true);
  const taskStats = trpc.actionItem.myStats.useQuery(undefined, { retry: false });
  const tasks = trpc.projectPlan.myTasks.useQuery({ statuses: ["not_started", "in_progress", "blocked"], assignedByMe: false },
    { enabled: flags.data?.projectPlan === true, retry: false });
  const all = (catalog.data ?? []).filter(detail => !mine || detail.project.ownerUserId === user?.id || detail.members.some(member => member.userId === user?.id));
  const displayed = all.filter(detail => filter === "all" || (filter === "completed" ? ["completed", "archived"].includes(detail.project.status) : !["completed", "archived"].includes(detail.project.status)));
  const loading = flags.isLoading || (flags.data?.projectSpace && catalog.isLoading);
  const failed = flags.isError || (flags.data?.projectSpace && catalog.isError);
  const count = (check: (detail: ProjectDetail) => boolean) => loading || failed || !flags.data?.projectSpace ? "—" : all.filter(check).length;
  const planEnabled = flags.data?.projectPlan === true;
  const flagsKnown = flags.isSuccess && typeof flags.data?.projectPlan === "boolean";
  const taskFailed = flags.isError || taskStats.isError || (planEnabled && tasks.isError);
  const taskLoading = !flagsKnown || taskStats.isLoading || taskStats.data == null
    || (planEnabled && (tasks.isLoading || tasks.data == null));
  const taskCount = taskFailed || taskLoading ? "—"
    : taskStats.data!.totalOpen + (planEnabled ? tasks.data!.length : 0);
  const taskNote = taskFailed ? "待办加载失败，请重试" : taskLoading ? "正在汇总待办…" : "查看任务与到期情况";
  async function retryTaskSummary() {
    const refreshed = await flags.refetch();
    if (refreshed.isError || typeof refreshed.data?.projectPlan !== "boolean") return;
    await Promise.allSettled([taskStats.refetch(), ...(refreshed.data.projectPlan ? [tasks.refetch()] : [])]);
  }
  return <div className="min-w-0 space-y-5">
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Metric icon={FolderKanban} label={mine ? "我的项目" : "可见项目"} value={count(() => true)} note={mine ? "本人负责或参与" : "当前账号有权查看"} />
      <Metric icon={Briefcase} label="进行中的项目" value={count(d => d.project.status === "active")} note="按实际项目状态统计" />
      <Metric icon={AlertCircle} label="受阻项目" value={count(d => d.project.isBlocked === 1 && d.project.status === "active")} note="需要关注的项目卡点" />
      <div className="flex min-w-0 flex-col gap-2">
        <Link to="/dashboard/tasks" aria-label="我的待办" className="block flex-1 rounded-xl focus-visible:outline-red-500"><Metric icon={ClipboardCheck} label="我的待办" value={taskCount} note={taskNote} /></Link>
        {taskFailed && <button type="button" onClick={() => void retryTaskSummary()} disabled={flags.isFetching || taskStats.isFetching || tasks.isFetching}
          className="self-start rounded-lg px-2 py-1 text-xs text-red-600 underline disabled:opacity-50">重试待办</button>}
      </div>
    </div>
    <section className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-4 sm:px-5">
        <div><h2 className="font-semibold text-zinc-800">{mine ? "我的项目" : "团队推进看板"}</h2><p className="mt-1 text-xs text-zinc-500">只展示当前账号有权查看的项目，点击可进入详情。</p></div>
        <div className="flex flex-wrap items-center gap-3"><label className="sr-only" htmlFor="workbench-project-filter">项目结项状态</label>
          <select id="workbench-project-filter" value={filter} onChange={e => setFilter(e.target.value as Filter)} className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-600">
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select><Link to="/projects" className="text-xs font-medium text-red-600 hover:underline">全部项目 →</Link></div>
      </header>
      {loading ? <p role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />正在加载项目…</p>
        : failed ? <div role="alert" className="p-6 text-sm text-red-700">项目加载失败，未将失败结果计为零。<button onClick={() => void (flags.isError ? flags.refetch() : catalog.refetch())} className="ml-3 underline">重试</button></div>
        : !flags.data?.projectSpace ? <p className="p-8 text-center text-sm text-zinc-500">项目空间尚未开放。</p>
        : displayed.length === 0 ? <div className="px-6 py-14 text-center"><FolderKanban className="mx-auto h-9 w-9 text-red-300" /><p className="mt-4 font-medium text-zinc-700">暂无符合条件的项目</p><p className="mt-2 text-sm text-zinc-400">调整筛选，或从知识包生成开始创建和关联项目。</p><Link to="/process-recording" className="mt-4 inline-flex text-sm font-medium text-red-600">生成知识包 →</Link></div>
        : mine ? <div>{displayed.map(detail => <ProjectRow key={detail.project.id} detail={detail} />)}</div> : <TeamStageBoard projects={displayed} />}
    </section>
    {!mine && <details className="rounded-xl border border-zinc-200/80 bg-white p-4 sm:p-5" onToggle={event => setAnalytics(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium text-zinc-700">客户推进与业务统计<span className="ml-2 text-xs font-normal text-zinc-400">查看阶段看板、行业分布与客户动态</span></summary>
      {analytics && <div className="mt-5"><Suspense fallback={<p role="status" className="py-8 text-sm text-zinc-500">正在加载业务统计…</p>}><CustomerAnalytics /></Suspense></div>}
    </details>}
  </div>;
}
function ProjectRow({ detail }: { detail: ProjectDetail }) {
  const { project } = detail;
  const blocked = project.isBlocked === 1 && project.status === "active";
  return <Link to={"/projects/" + project.id} className="group grid gap-3 border-b border-zinc-100 p-4 transition-colors last:border-b-0 hover:bg-zinc-50 sm:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] sm:px-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
    <span className="min-w-0"><span className="block break-words text-sm font-medium text-zinc-800 group-hover:text-red-600">{project.name}</span><span className="mt-1 block break-words text-xs text-zinc-400">{detail.customerName || "未关联客户"} · {project.code}</span></span>
    <span className="flex items-center gap-2 text-xs text-zinc-600"><span className={"h-1.5 w-1.5 shrink-0 rounded-full " + (blocked ? "bg-red-500" : project.status === "completed" ? "bg-emerald-500" : "bg-zinc-300")} />{detail.stageName || "未设阶段"}<span className={blocked ? "text-red-600" : "text-zinc-400"}>{blocked ? "受阻" : statusNames[project.status] || project.status}</span></span>
    <span className="flex items-center gap-2 text-xs text-zinc-500"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-red-50 text-[11px] text-red-600">{(detail.ownerName || "待").slice(0, 1)}</span>{detail.ownerName || "待指定负责人"}</span>
    <span className="hidden items-center justify-end text-xs text-zinc-400 lg:flex">查看项目<ArrowUpRight className="ml-1 h-3.5 w-3.5" /></span>
  </Link>;
}
function Metric({ icon: Icon, label, value, note }: { icon: typeof FolderKanban; label: string; value: string | number; note: string }) {
  return <div className="h-full rounded-xl border border-zinc-200/80 bg-white p-4 shadow-sm transition-shadow hover:shadow-md sm:p-5">
    <div className="flex items-center justify-between gap-2"><p className="text-xs text-zinc-500">{label}</p><span className="rounded-lg bg-red-50 p-2 text-red-500"><Icon className="h-4 w-4" /></span></div>
    <p className="mt-3 text-3xl font-semibold tracking-tight text-zinc-900">{value}</p><p className="mt-2 text-[11px] text-zinc-400">{note}</p>
  </div>;
}
