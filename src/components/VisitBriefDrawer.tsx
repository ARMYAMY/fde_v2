/**
 * VisitBriefDrawer — 拜访前简报抽屉（v2.1）
 * 客户详情页顶部按钮触发，支持生成/重新生成/备注/导出 Markdown
 */
import { useEffect, useState } from 'react';
import { trpc } from '@/providers/trpc';
import { AlertTriangle, ClipboardList, Download, Eye, PencilLine, RefreshCw, Target, Users, X } from 'lucide-react';

type BriefJson = {
  snapshot?: string;
  keyPeople?: { name: string; role: string; note: string }[];
  risks?: string[];
  suggestions?: string[];
  suggestedTalkTracks?: string[];
  openItems?: { id: number; content: string; owner: string; dueDate: string | null; overdueDays: number | null }[];
  commitmentCounts?: { done: number; open: number; overdue: number; pendingConfirm: number };
};

export default function VisitBriefDrawer({ customerGroupId, customerName, canWrite = false }: { customerGroupId: number; customerName: string; canWrite?: boolean }) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<string | null>(null);
  const utils = trpc.useUtils();

  const { data: latest, isLoading } = trpc.visitBrief.latest.useQuery(
    { customerGroupId },
    { enabled: open }
  );
  const generateMut = trpc.visitBrief.generate.useMutation();
  const notesMut = trpc.visitBrief.saveNotes.useMutation({
    onSuccess: () => utils.visitBrief.latest.invalidate({ customerGroupId }),
  });

  // 生成后轮询任务状态
  const [taskId, setTaskId] = useState<number | null>(null);
  const { data: task } = trpc.visitAnalysis.status.useQuery(
    { taskId: taskId! },
    {
      enabled: taskId != null,
      refetchInterval: (q) => {
        const st = q.state.data?.status;
        return st === 'pending' || st === 'running' ? 2000 : false;
      },
    }
  );
  useEffect(() => {
    if (task?.status !== 'done' || taskId == null) return;
    // 任务完成后刷新简报；taskId 保留，生成态由 task?.status 推导，故无需在 effect 里 setState。
    void utils.visitBrief.latest.invalidate({ customerGroupId });
  }, [task?.status, taskId, customerGroupId, utils]);

  const brief = (latest?.found ? latest.brief : null) as BriefJson | null;
  const generating = generateMut.isPending || (taskId != null && task?.status !== 'done');

  const handleGenerate = async () => {
    const r = await generateMut.mutateAsync({ customerGroupId });
    setTaskId(r.taskId);
  };

  const handleExport = () => {
    if (!brief) return;
    const lines = [
      `# 拜访简报：${customerName}`,
      '',
      `## 现状\n${brief.snapshot || ''}`,
      '',
      `## 关键人\n${(brief.keyPeople || []).map((p) => `- ${p.name}（${p.role}）：${p.note}`).join('\n')}`,
      '',
      `## 遗留事项\n${(brief.openItems || []).map((i) => `- (${i.owner === 'us' ? '我方' : '客户'}) ${i.content}${i.dueDate ? `（截止 ${i.dueDate}）` : ''}`).join('\n')}`,
      '',
      `## 风险\n${(brief.risks || []).map((r) => `- ${r}`).join('\n')}`,
      '',
      `## 拜访建议\n${(brief.suggestions || []).map((s) => `- ${s}`).join('\n')}`,
      '',
      notes ? `## 备注\n${notes}` : '',
    ].join('\n');
    const blob = new Blob([lines], { type: 'text/markdown' });
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = `拜访简报-${customerName}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] transition-colors"
      >
        <ClipboardList className="w-4 h-4" />
        拜访简报
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 bg-black/30" onClick={() => setOpen(false)} />
          <div className="relative w-full max-w-lg bg-white text-[#18181b] h-full shadow-xl overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-[#e4e4e7] p-4 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-[#18181b]"><ClipboardList className="h-4 w-4" />拜访简报 · {customerName}</h2>
              <div className="flex items-center gap-2">
                {canWrite && (
                  <button
                    onClick={handleGenerate}
                    disabled={generating}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-[#ed1c24] text-white rounded-lg hover:bg-[#d00018] disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${generating ? 'animate-spin' : ''}`} />
                    {brief ? '重新生成' : '生成简报'}
                  </button>
                )}
                {brief && (
                  <button onClick={handleExport} className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-white text-[#18181b] border border-[#e4e4e7] rounded-lg hover:bg-black/5">
                    <Download className="w-3 h-3" /> 导出
                  </button>
                )}
                <button onClick={() => setOpen(false)} className="p-1.5 hover:bg-black/5 rounded-lg">
                  <X className="w-4 h-4 text-[#71717a]" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-5">
              {generating && (
                <p className="text-sm text-[#71717a] flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-[#ed1c24]" />
                  AI 正在汇总该客户的历史沉淀，生成简报…
                </p>
              )}
              {task?.status === 'failed' && (
                <p className="text-sm text-red-600">生成失败：{task.displayError || '未知错误'}，请点击重新生成</p>
              )}
              {isLoading && <p className="text-sm text-[#a1a1aa]">加载中…</p>}
              {!brief && !generating && !isLoading && (
                <p className="text-sm text-[#a1a1aa]">还没有简报，点击右上角「生成简报」。</p>
              )}

              {brief && !generating && (
                <>
                  {brief.commitmentCounts && (
                    <div className="flex gap-3 text-xs">
                      <span className="px-2 py-1 bg-green-50 text-green-700 rounded">已完成 {brief.commitmentCounts.done}</span>
                      <span className="px-2 py-1 bg-red-50 text-red-700 rounded">进行中 {brief.commitmentCounts.open}</span>
                      <span className="px-2 py-1 bg-red-50 text-red-700 rounded">已逾期 {brief.commitmentCounts.overdue}</span>
                      <span className="px-2 py-1 bg-amber-50 text-amber-700 rounded">待确认 {brief.commitmentCounts.pendingConfirm}</span>
                    </div>
                  )}

                  {brief.snapshot && (
                    <section>
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#71717a]"><Eye className="h-3.5 w-3.5" />30秒看懂现状</h3>
                      <p className="text-sm text-[#3f3f46] leading-relaxed">{brief.snapshot}</p>
                    </section>
                  )}

                  {(brief.keyPeople?.length ?? 0) > 0 && (
                    <section>
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#71717a]"><Users className="h-3.5 w-3.5" />关键人速览</h3>
                      <div className="space-y-1">
                        {brief.keyPeople!.map((p, i) => (
                          <p key={i} className="text-sm text-[#3f3f46]">{p.name}（{p.role}）— {p.note}</p>
                        ))}
                      </div>
                    </section>
                  )}

                  {(brief.openItems?.length ?? 0) > 0 && (
                    <section>
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#71717a]"><ClipboardList className="h-3.5 w-3.5" />遗留事项</h3>
                      <div className="space-y-1">
                        {brief.openItems!.map((i) => (
                          <p key={i.id} className="text-sm text-[#3f3f46]">
                            {i.owner === 'us' ? '我方承诺' : '客户承诺'}：{i.content}
                            {i.overdueDays != null && i.overdueDays > 0 && (
                              <span className="text-red-500 text-xs ml-1">（已逾期 {i.overdueDays} 天）</span>
                            )}
                          </p>
                        ))}
                      </div>
                    </section>
                  )}

                  {(brief.risks?.length ?? 0) > 0 && (
                    <section>
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#71717a]"><AlertTriangle className="h-3.5 w-3.5" />风险提示</h3>
                      {brief.risks!.map((r, i) => <p key={i} className="text-sm text-[#92400e]">· {r}</p>)}
                    </section>
                  )}

                  {(brief.suggestions?.length ?? 0) > 0 && (
                    <section>
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#71717a]"><Target className="h-3.5 w-3.5" />本次拜访建议</h3>
                      {brief.suggestions!.map((s, i) => <p key={i} className="text-sm text-[#1e40af]">· {s}</p>)}
                    </section>
                  )}

                  <section>
                    <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#71717a]"><PencilLine className="h-3.5 w-3.5" />我的备注</h3>
                    {canWrite ? (
                      <>
                        <textarea
                          className="w-full text-sm text-[#18181b] placeholder:text-[#a1a1aa] border border-[#e4e4e7] rounded-lg p-2 min-h-[80px] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
                          value={notes ?? (latest?.found ? latest.notes ?? '' : '')}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder="补充人工笔记…"
                        />
                        <button
                          onClick={() => latest?.found && notesMut.mutate({ briefId: latest.id, notes: notes ?? '' })}
                          className="mt-1 px-3 py-1.5 text-xs bg-white text-[#18181b] border border-[#e4e4e7] rounded-lg hover:bg-black/5"
                        >
                          保存备注
                        </button>
                      </>
                    ) : (
                      <p className="text-sm text-[#3f3f46] whitespace-pre-wrap">
                        {latest?.found && latest.notes ? latest.notes : '暂无备注'}
                      </p>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
