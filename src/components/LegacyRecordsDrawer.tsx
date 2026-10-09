import { useState } from 'react';
import { ArchiveRestore, Link2, Loader2 } from 'lucide-react';
import type { LegacySourceType } from '@contracts/legacyRecords';
import { trpc } from '@/providers/trpc';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';

const typeText: Record<LegacySourceType, string> = {
  visit: '拜访记录',
  transcript: '会议原稿',
  visit_summary: '拜访总结',
  visit_brief: '拜访简报',
  action_item: '行动项',
  milestone: '里程碑',
  weekly_progress: '周进展',
};

type SelectedSource = { sourceType: LegacySourceType; sourceId: number; title: string };

export default function LegacyRecordsDrawer({ customerGroupId }: { customerGroupId: number }) {
  const utils = trpc.useUtils();
  const [selected, setSelected] = useState<SelectedSource | null>(null);
  const [message, setMessage] = useState('');
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const enabled = flags.data?.legacyAssignment === true;
  const records = trpc.legacyRecords.listByCustomer.useQuery(
    { customerGroupId },
    { enabled, retry: false },
  );
  const destinations = trpc.legacyRecords.suggestAssignments.useQuery(
    { sourceType: selected?.sourceType ?? 'visit', sourceId: selected?.sourceId ?? 1 },
    { enabled: enabled && selected !== null, retry: false },
  );
  const confirm = trpc.legacyRecords.confirmAssignment.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.legacyRecords.listByCustomer.invalidate({ customerGroupId }),
        utils.project.list.invalidate(),
      ]);
      setMessage('资料已关联，原始内容没有被复制。');
      setSelected(null);
    },
  });

  if (!enabled) return null;

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" className="border-white/20 bg-white/10 text-white hover:bg-white/20 hover:text-white">
          <ArchiveRestore />历史资料池
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>历史资料待归属</SheetTitle>
          <SheetDescription>历史记录默认留在客户名下。确认后只建立引用，不复制或改写原文。</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-8">
          {message && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{message}</div>}
          {confirm.error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{confirm.error.message}</div>}
          {records.isLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-blue-600" /></div>
          ) : (records.data ?? []).length === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-slate-500">这个客户还没有可归属的历史资料。</div>
          ) : (
            <div className="space-y-2">
              {(records.data ?? []).map(record => {
                const linkedCount = 'linkedProjectIds' in record ? record.linkedProjectIds.length : record.projectId ? 1 : 0;
                return (
                  <div key={`${record.sourceType}:${record.sourceId}`} className="rounded-lg border p-3">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2"><span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">{typeText[record.sourceType]}</span>{linkedCount > 0 && <span className="text-[11px] text-emerald-600">已关联 {linkedCount} 个项目</span>}</div>
                        <p className="mt-1 truncate text-sm font-medium text-slate-800">{record.title}</p>
                        <p className="text-xs text-slate-400">{record.occurredAt ? new Date(record.occurredAt).toLocaleString('zh-CN') : '时间未记录'}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => setSelected({ sourceType: record.sourceType, sourceId: record.sourceId, title: record.title })}><Link2 />关联</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {selected && (
            <div className="sticky bottom-0 rounded-xl border bg-white p-4 shadow-lg">
              <p className="text-sm font-semibold text-slate-900">关联“{selected.title}”</p>
              <p className="mt-1 text-xs text-slate-500">仅显示你有编辑权限、且属于同一客户的项目。</p>
              {destinations.isLoading ? <Loader2 className="mt-4 h-5 w-5 animate-spin" /> : destinations.data?.projects.length ? <div className="mt-3 space-y-2">{destinations.data.projects.map(project => {
                const record = records.data?.find(item => item.sourceType === selected.sourceType && item.sourceId === selected.sourceId);
                const suggestion = record?.suggestions.find(item => item.projectId === project.id);
                return <button key={project.id} disabled={confirm.isPending} onClick={() => confirm.mutate({ sourceType: selected.sourceType, sourceId: selected.sourceId, projectId: project.id, expectedProjectVersion: project.version, assignmentId: suggestion?.id, expectedAssignmentVersion: suggestion?.version })} className="flex w-full items-center justify-between rounded-lg border p-3 text-left hover:border-blue-400 hover:bg-blue-50 disabled:opacity-50"><span><span className="block text-sm font-medium">{project.name}</span><span className="text-xs text-slate-500">{project.code} · {project.businessType === 'project' ? '项目' : '商机'}</span></span><Link2 className="h-4 w-4 text-blue-600" /></button>;
              })}</div> : <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-700">没有可关联项目。请先创建项目，或请负责人把你加入项目成员。</p>}
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => setSelected(null)}>取消</Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
