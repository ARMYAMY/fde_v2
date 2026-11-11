import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../api/router';
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { BriefcaseBusiness, ChevronLeft, ChevronRight, Loader2, Plus, Search } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type RouterOutputs = inferRouterOutputs<AppRouter>;
type ProjectRow = RouterOutputs['project']['list']['items'][number];

const statusText: Record<string, string> = {
  active: '进行中',
  on_hold: '暂停',
  completed: '已完成',
  archived: '已归档',
};

const riskClass: Record<string, string> = {
  low: 'bg-emerald-50 text-emerald-700',
  medium: 'bg-amber-50 text-amber-700',
  high: 'bg-red-50 text-red-700',
};

export default function ProjectList() {
  const navigate = useNavigate();
  const { user, isAdmin } = useAuth();
  const utils = trpc.useUtils();
  const [cursorStack, setCursorStack] = useState<Array<number | undefined>>([undefined]);
  const [businessType, setBusinessType] = useState<'opportunity' | 'project' | 'all'>('all');
  const [status, setStatus] = useState<'active' | 'on_hold' | 'completed' | 'archived' | 'all'>('active');
  const [customerGroupId, setCustomerGroupId] = useState<number | 'all'>('all');
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    customerGroupId: '',
    name: '',
    businessType: 'opportunity' as 'opportunity' | 'project',
    ownerUserId: String(user?.id ?? ''),
    ownerMemberRole: 'fde' as 'sales' | 'fde' | 'developer' | 'reviewer' | 'observer',
    stageId: '',
    riskLevel: 'low' as 'low' | 'medium' | 'high',
    objective: '',
  });

  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const enabled = flags.data?.projectSpace === true;
  const customers = trpc.customerGroup.list.useQuery(undefined, { enabled, retry: false });
  const members = trpc.project.availableMembers.useQuery(undefined, { enabled, retry: false });
  const stages = trpc.stage.list.useQuery(
    { stageType: form.businessType },
    { enabled, retry: false },
  );
  const projects = trpc.project.list.useQuery(
    {
      cursor: cursorStack.at(-1),
      limit: 30,
      businessType: businessType === 'all' ? undefined : businessType,
      status: status === 'all' ? undefined : status,
      customerGroupId: customerGroupId === 'all' ? undefined : customerGroupId,
      search: search || undefined,
    },
    { enabled, retry: false, placeholderData: previous => previous },
  );

  useEffect(() => {
    setCursorStack([undefined]);
  }, [businessType, status, customerGroupId, search]);

  useEffect(() => {
    if (user?.id && !form.ownerUserId) {
      setForm(current => ({ ...current, ownerUserId: String(user.id) }));
    }
  }, [form.ownerUserId, user?.id]);

  useEffect(() => {
    const rows = stages.data ?? [];
    if (rows.length > 0 && !rows.some(stage => String(stage.id) === form.stageId)) {
      const preferred = rows.find(stage => stage.isDefault === 1) ?? rows[0];
      setForm(current => ({ ...current, stageId: String(preferred.id) }));
    }
  }, [form.stageId, stages.data]);

  const creating = useRef(false);
  const createProject = trpc.project.create.useMutation({
    onSettled: () => { creating.current = false; },
    onSuccess: async project => {
      await utils.project.list.invalidate();
      setCreateOpen(false);
      navigate(`/projects/${project.id}`);
    },
  });

  const canCreate = Boolean(form.customerGroupId && form.name.trim() && form.ownerUserId && form.stageId);
  function handleCreate() {
    // Two clicks can arrive before React renders the pending state.
    if (!canCreate || creating.current) return;
    creating.current = true;
    createProject.mutate({
      customerGroupId: Number(form.customerGroupId),
      name: form.name,
      businessType: form.businessType,
      ownerUserId: Number(form.ownerUserId),
      ownerMemberRole: form.ownerMemberRole,
      stageId: Number(form.stageId),
      objective: form.objective || null,
      accessLevel: 'internal',
      riskLevel: form.riskLevel,
    });
  }

  const createError = createProject.error;
  const rejectionCode = createError?.data?.code;
  const explicitlyRejected = rejectionCode && ['BAD_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'PRECONDITION_FAILED'].includes(rejectionCode);
  const createErrorMessage = explicitlyRejected
    ? createError?.message
    : '未收到创建结果。请先刷新项目列表，按名称和负责人核对，确认没有记录后再创建。';

  function changeCreateOpen(open: boolean) {
    if (!creating.current) setCreateOpen(open);
  }

  const columns = useMemo<ColumnDef<ProjectRow>[]>(() => [
    {
      accessorKey: 'code',
      header: '项目编号',
      cell: info => <span className="font-mono text-xs text-slate-500">{String(info.getValue())}</span>,
    },
    {
      accessorKey: 'name',
      header: '项目',
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-slate-900">{row.original.name}</p>
          <p className="text-xs text-slate-500">{row.original.customerName}</p>
        </div>
      ),
    },
    {
      accessorKey: 'businessType',
      header: '类型',
      cell: info => (
        <span className="rounded-full bg-blue-50 px-2 py-1 text-xs text-blue-700">
          {info.getValue() === 'project' ? '项目' : '商机'}
        </span>
      ),
    },
    {
      accessorKey: 'ownerName',
      header: '负责人',
      cell: info => String(info.getValue()),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: info => statusText[String(info.getValue())] ?? String(info.getValue()),
    },
    {
      accessorKey: 'nextAction',
      header: '下一步',
      cell: info => <span className="block max-w-56 truncate text-slate-600">{String(info.getValue() || '尚未关联行动项')}</span>,
    },
    {
      accessorKey: 'riskLevel',
      header: '风险',
      cell: info => {
        const value = String(info.getValue());
        return (
          <span className={`rounded-full px-2 py-1 text-xs ${riskClass[value] ?? 'bg-slate-50 text-slate-600'}`}>
            {value === 'high' ? '高' : value === 'medium' ? '中' : '低'}
          </span>
        );
      },
    },
    {
      accessorKey: 'updatedAt',
      header: '最近更新',
      cell: info => {
        const value = info.getValue<Date | null>();
        return value ? new Date(value).toLocaleDateString('zh-CN') : '-';
      },
    },
  ], []);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table is the selected table engine.
  const table = useReactTable({
    data: projects.data?.items ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  if (flags.isLoading) {
    return <div className="flex justify-center py-20"><Loader2 className="h-7 w-7 animate-spin text-blue-600" /></div>;
  }
  if (!enabled) {
    return (
      <Card className="mx-auto mt-16 max-w-xl">
        <CardContent className="p-8 text-center">
          <BriefcaseBusiness className="mx-auto mb-3 h-10 w-10 text-slate-300" />
          <h1 className="text-lg font-semibold text-slate-800">项目空间尚未开放</h1>
          <p className="mt-2 text-sm text-slate-500">当前仍可继续使用客户、任务和周报等原有功能。</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">项目</h1>
          <p className="mt-1 text-sm text-slate-500">一个客户可以拥有多个商机和项目，历史资料不会被强制归入虚构项目。</p>
        </div>
        <Button onClick={() => setCreateOpen(true)}><Plus />新建商机或项目</Button>
      </div>

      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="grid gap-3 md:grid-cols-[1fr_160px_160px_200px]">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索项目编号、名称或客户" className="pl-9" />
            </div>
            <select value={businessType} onChange={event => setBusinessType(event.target.value as typeof businessType)} className="rounded-md border bg-white px-3 text-sm">
              <option value="all">全部类型</option><option value="opportunity">商机</option><option value="project">项目</option>
            </select>
            <select value={status} onChange={event => setStatus(event.target.value as typeof status)} className="rounded-md border bg-white px-3 text-sm">
              <option value="all">全部状态</option><option value="active">进行中</option><option value="on_hold">暂停</option><option value="completed">已完成</option><option value="archived">已归档</option>
            </select>
            <select value={customerGroupId} onChange={event => setCustomerGroupId(event.target.value === 'all' ? 'all' : Number(event.target.value))} className="rounded-md border bg-white px-3 text-sm">
              <option value="all">全部客户</option>
              {(customers.data ?? []).map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
          </div>

          {projects.isLoading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-blue-600" /></div>
          ) : table.getRowModel().rows.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-500">暂无匹配项目。可以先创建一个最小项目空间。</div>
          ) : (
            <Table>
              <TableHeader>{table.getHeaderGroups().map(group => <TableRow key={group.id}>{group.headers.map(header => <TableHead key={header.id}>{header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}</TableHead>)}</TableRow>)}</TableHeader>
              <TableBody>{table.getRowModel().rows.map(row => <TableRow key={row.id} className="cursor-pointer" onClick={() => navigate(`/projects/${row.original.id}`)}>{row.getVisibleCells().map(cell => <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>)}</TableRow>)}</TableBody>
            </Table>
          )}

          <div className="flex items-center justify-between border-t pt-3">
            <Button variant="outline" size="sm" disabled={cursorStack.length === 1} onClick={() => setCursorStack(current => current.slice(0, -1))}><ChevronLeft />上一页</Button>
            <span className="text-xs text-slate-500">第 {cursorStack.length} 页</span>
            <Button variant="outline" size="sm" disabled={!projects.data?.nextCursor} onClick={() => projects.data?.nextCursor && setCursorStack(current => [...current, projects.data!.nextCursor])}>下一页<ChevronRight /></Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={changeCreateOpen}>
        <DialogContent showCloseButton={!createProject.isPending}>
          <DialogHeader><DialogTitle>新建项目空间</DialogTitle><DialogDescription>先填写最少信息，后续再逐步补充。项目编号由系统自动生成。</DialogDescription></DialogHeader>
          <fieldset className="space-y-3" disabled={createProject.isPending}
            onChange={() => { if (explicitlyRejected) createProject.reset(); }}>
            <label className="block text-sm">客户<select value={form.customerGroupId} onChange={event => setForm(current => ({ ...current, customerGroupId: event.target.value }))} className="mt-1 h-10 w-full rounded-md border bg-white px-3"><option value="">请选择客户</option>{(customers.data ?? []).map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
            <label className="block text-sm">名称<Input className="mt-1" value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} placeholder="例如：知识库培训试点" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm">类型<select value={form.businessType} onChange={event => setForm(current => ({ ...current, businessType: event.target.value as 'opportunity' | 'project' }))} className="mt-1 h-10 w-full rounded-md border bg-white px-3"><option value="opportunity">商机</option><option value="project">项目</option></select></label>
              <label className="block text-sm">负责人<select value={form.ownerUserId} disabled={!isAdmin} onChange={event => setForm(current => ({ ...current, ownerUserId: event.target.value }))} className="mt-1 h-10 w-full rounded-md border bg-white px-3 disabled:bg-slate-50">{(members.data ?? []).map(member => <option key={member.id} value={member.id}>{member.displayName || member.username}</option>)}</select></label>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block text-sm">阶段<select value={form.stageId} onChange={event => setForm(current => ({ ...current, stageId: event.target.value }))} className="mt-1 h-10 w-full rounded-md border bg-white px-3">{(stages.data ?? []).map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label>
              <label className="block text-sm">负责人职责<select value={form.ownerMemberRole} onChange={event => setForm(current => ({ ...current, ownerMemberRole: event.target.value as typeof current.ownerMemberRole }))} className="mt-1 h-10 w-full rounded-md border bg-white px-3"><option value="sales">销售</option><option value="fde">FDE</option><option value="developer">开发</option><option value="reviewer">审核人</option><option value="observer">观察者</option></select></label>
              <label className="block text-sm">风险<select value={form.riskLevel} onChange={event => setForm(current => ({ ...current, riskLevel: event.target.value as typeof current.riskLevel }))} className="mt-1 h-10 w-full rounded-md border bg-white px-3"><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></label>
            </div>
            <label className="block text-sm">目标<textarea value={form.objective} onChange={event => setForm(current => ({ ...current, objective: event.target.value }))} rows={3} className="mt-1 w-full rounded-md border p-3 text-sm" placeholder="客户希望解决什么问题？" /></label>
            {createError && <p role="alert" className="text-sm text-red-600">{createErrorMessage}</p>}
          </fieldset>
          <DialogFooter>
            <Button variant="outline" disabled={createProject.isPending} onClick={() => changeCreateOpen(false)}>取消</Button>
            <Button disabled={!canCreate || createProject.isPending} onClick={handleCreate}>
              <span aria-hidden="true" className="inline-flex items-center justify-center">
                {createProject.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
              </span>
              <span>{createProject.isPending ? '创建中…' : '创建'}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
