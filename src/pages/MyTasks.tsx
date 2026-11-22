import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { AlertCircle, CalendarDays, CheckCircle2, Clock3, FolderKanban, ListChecks } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { Card, CardContent } from '@/components/ui/card';
import { GameIcon } from '@/components/icons/GameIcon';
import { presetIconSvg } from '@/components/icons/presetIcons';

type TaskTab = 'open' | 'in_progress' | 'done' | 'assigned_by_me';

const TABS: { value: TaskTab; label: string }[] = [
  { value: 'open', label: '待处理' },
  { value: 'in_progress', label: '进行中' },
  { value: 'done', label: '已完成' },
  { value: 'assigned_by_me', label: '我指派的' },
];

const PRIORITY_LABELS: Record<string, { label: string; className: string }> = {
  high: { label: '紧急', className: 'bg-red-50 text-red-700' },
  medium: { label: '重要', className: 'bg-amber-50 text-amber-700' },
  normal: { label: '普通', className: 'bg-slate-100 text-slate-600' },
};

const STATUS_LABELS: Record<string, string> = {
  open: '待处理',
  in_progress: '进行中',
  done: '已完成',
  cancelled: '已取消',
  unknown: '待确认',
};

export default function MyTasks() {
  const [tab, setTab] = useState<TaskTab>('open');
  const [error, setError] = useState('');
  const utils = trpc.useUtils();
  const featureFlags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const input =
    tab === 'assigned_by_me'
      ? { filter: 'assigned_by_me' as const }
      : { filter: 'mine' as const, status: tab };
  const tasksQuery = trpc.actionItem.listMyTasks.useQuery(input, {
    refetchOnWindowFocus: true,
  });
  const statsQuery = trpc.actionItem.myStats.useQuery();
  const projectTaskInput = tab === 'assigned_by_me'
    ? { assignedByMe: true }
    : { statuses: tab === 'open' ? ['not_started' as const] : tab === 'in_progress' ? ['in_progress' as const, 'blocked' as const] : ['done' as const], assignedByMe: false };
  const projectTasksQuery = trpc.projectPlan.myTasks.useQuery(projectTaskInput, { enabled: featureFlags.data?.projectPlan === true, refetchOnWindowFocus: true });
  const activeProjectTasksQuery = trpc.projectPlan.myTasks.useQuery(
    { statuses: ['not_started', 'in_progress', 'blocked'], assignedByMe: false },
    { enabled: featureFlags.data?.projectPlan === true, refetchOnWindowFocus: true },
  );
  const statusMutation = trpc.actionItem.updateStatus.useMutation({
    onSuccess: async () => {
      setError('');
      await Promise.all([
        utils.actionItem.listMyTasks.invalidate(),
        utils.actionItem.myStats.invalidate(),
        utils.projectPlan.myTasks.invalidate(),
      ]);
    },
    onError: (err) => setError(err.message),
  });
  const projectStatusMutation = trpc.projectPlan.changeTaskStatus.useMutation({
    onSuccess: async () => {
      setError('');
      await Promise.all([
        utils.projectPlan.myTasks.invalidate(),
        utils.projectPlan.list.invalidate(),
        utils.projectMemory.progressTimeline.invalidate(),
      ]);
    },
    onError: (err) => setError(err.message),
  });

  const legacyStats = statsQuery.data ?? {
    totalOpen: 0,
    overdueCount: 0,
    dueTodayCount: 0,
    highPriorityCount: 0,
  };
  const activeProjectTasks = activeProjectTasksQuery.data ?? [];
  const today = new Date().toLocaleDateString('en-CA');
  const stats = {
    totalOpen: legacyStats.totalOpen + activeProjectTasks.length,
    overdueCount: legacyStats.overdueCount + activeProjectTasks.filter(item => item.overdue).length,
    dueTodayCount: legacyStats.dueTodayCount + activeProjectTasks.filter(item => item.plannedEndDate === today).length,
    highPriorityCount: legacyStats.highPriorityCount + activeProjectTasks.filter(item => item.priority === 'high').length,
  };
  const tasks = tasksQuery.data ?? [];
  const projectTasks = projectTasksQuery.data ?? [];

  const changeStatus = (task: (typeof tasks)[number], status: 'in_progress' | 'done' | 'open') => {
    statusMutation.mutate({ itemId: task.id, status, expectedVersion: task.version });
  };
  const changeProjectStatus = (task: (typeof projectTasks)[number], status: 'not_started' | 'in_progress' | 'done') => {
    projectStatusMutation.mutate({ taskId: task.id, status, expectedVersion: task.version, expectedProjectVersion: task.projectVersion });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2.5 text-xl font-bold text-slate-900">
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.myTasks} size={18} /></span>
          我的任务
        </h1>
        <p className="text-sm text-slate-500 mt-1">查看分配给我的承诺、跟进事项和到期情况。</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard label="待处理" value={stats.totalOpen} icon={<ListChecks className="w-4 h-4" />} />
        <StatCard label="已逾期" value={stats.overdueCount} danger icon={<AlertCircle className="w-4 h-4" />} />
        <StatCard label="今日到期" value={stats.dueTodayCount} icon={<CalendarDays className="w-4 h-4" />} />
        <StatCard label="紧急任务" value={stats.highPriorityCount} icon={<Clock3 className="w-4 h-4" />} />
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {TABS.map((item) => (
          <button
            key={item.value}
            onClick={() => setTab(item.value)}
            className={`px-4 py-2 rounded-lg text-sm whitespace-nowrap transition-colors ${
              tab === item.value
                ? 'bg-[#ed1c24] text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {tasksQuery.isLoading || (featureFlags.data?.projectPlan && projectTasksQuery.isLoading) ? (
        <div className="text-sm text-slate-500 py-10 text-center">正在加载任务…</div>
      ) : tasks.length === 0 && projectTasks.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-slate-500">
            当前页签没有任务。
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {projectTasks.map((task) => {
            const priority = PRIORITY_LABELS[task.priority] ?? PRIORITY_LABELS.normal;
            return <Card key={`project-${task.id}`} className={task.overdue ? 'border-red-200' : 'border-blue-200'}>
              <CardContent className="p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/projects/${task.projectId}?tab=plan`} className="inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline"><FolderKanban className="h-3.5 w-3.5" />{task.projectName}</Link>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${priority.className}`}>{priority.label}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${task.status === 'blocked' ? 'bg-red-50 text-red-700' : task.status === 'done' ? 'bg-emerald-50 text-emerald-700' : task.status === 'in_progress' ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>{task.status === 'not_started' ? '待处理' : task.status === 'in_progress' ? '进行中' : task.status === 'blocked' ? '已阻塞' : task.status === 'done' ? '已完成' : task.status}</span>
                    </div>
                    <p className="text-sm font-medium leading-relaxed text-slate-800">{task.title}</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500"><span>客户：{task.customerName}</span>{task.plannedEndDate && <span className={task.overdue ? 'font-medium text-red-600' : ''}>截止：{task.plannedEndDate}{task.overdue ? '（已逾期）' : ''}</span>}<span>来源：项目计划</span></div>
                    {task.blockerNote && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">阻塞：{task.blockerNote}</p>}
                  </div>
                  {task.status !== 'done' && task.status !== 'cancelled' && <div className="flex flex-shrink-0 gap-2">{task.status === 'not_started' && <button onClick={() => changeProjectStatus(task, 'in_progress')} disabled={projectStatusMutation.isPending} className="rounded-lg border border-blue-200 px-3 py-1.5 text-xs text-blue-700 hover:bg-blue-50 disabled:opacity-50">开始处理</button>}<button onClick={() => changeProjectStatus(task, 'done')} disabled={projectStatusMutation.isPending} className="inline-flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-xs text-white hover:bg-green-700 disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" />完成</button></div>}
                  {task.status === 'done' && tab !== 'assigned_by_me' && <button onClick={() => changeProjectStatus(task, 'not_started')} disabled={projectStatusMutation.isPending} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50">重新打开</button>}
                </div>
              </CardContent>
            </Card>;
          })}
          {tasks.map((task) => {
            const priority = PRIORITY_LABELS[task.priority] ?? PRIORITY_LABELS.normal;
            const isOverdue = task.overdueDays != null;
            return (
              <Card key={task.id} className={isOverdue ? 'border-red-200' : ''}>
                <CardContent className="p-4">
                  <div className="flex flex-col lg:flex-row lg:items-start gap-3">
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/customers/${encodeURIComponent(task.customerGroupName)}`}
                          className="text-sm font-medium text-blue-700 hover:underline"
                        >
                          {task.customerGroupName}
                        </Link>
                        <span className={`text-xs rounded-full px-2 py-0.5 ${priority.className}`}>
                          {priority.label}
                        </span>
                        <span className="text-xs rounded-full px-2 py-0.5 bg-slate-100 text-slate-600">
                          {STATUS_LABELS[task.status] ?? task.status}
                        </span>
                      </div>
                      <p className="text-sm text-slate-800 leading-relaxed">{task.content}</p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                        <span>负责人：{task.assigneeName || '未指派'}</span>
                        {task.dueDate && (
                          <span className={isOverdue ? 'text-red-600 font-medium' : ''}>
                            截止：{task.dueDate}
                            {isOverdue && `（逾期${task.overdueDays}天）`}
                          </span>
                        )}
                        <span>来源：{task.sourceType === 'visit_commitment' ? '拜访承诺' : task.sourceType}</span>
                      </div>
                      {task.notes && <p className="text-xs text-slate-500">备注：{task.notes}</p>}
                    </div>

                    {task.status !== 'done' && task.status !== 'cancelled' && (
                      <div className="flex gap-2 flex-shrink-0">
                        {task.status === 'open' && (
                          <button
                            onClick={() => changeStatus(task, 'in_progress')}
                            disabled={statusMutation.isPending}
                            className="px-3 py-1.5 text-xs rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                          >
                            开始处理
                          </button>
                        )}
                        <button
                          onClick={() => changeStatus(task, 'done')}
                          disabled={statusMutation.isPending}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> 完成
                        </button>
                      </div>
                    )}
                    {task.status === 'done' && tab !== 'assigned_by_me' && (
                      <button
                        onClick={() => changeStatus(task, 'open')}
                        disabled={statusMutation.isPending}
                        className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        重新打开
                      </button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  icon,
  danger = false,
}: {
  label: string;
  value: number;
  icon: ReactNode;
  danger?: boolean;
}) {
  return (
    <Card>
      <CardContent className="p-4 flex items-center justify-between">
        <div>
          <p className="text-xs text-slate-500">{label}</p>
          <p className={`text-2xl font-bold mt-1 ${danger && value > 0 ? 'text-red-600' : 'text-slate-900'}`}>
            {value}
          </p>
        </div>
        <div className={danger && value > 0 ? 'text-red-500' : 'text-slate-400'}>{icon}</div>
      </CardContent>
    </Card>
  );
}
