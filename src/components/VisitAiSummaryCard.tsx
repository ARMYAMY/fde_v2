/**
 * VisitAiSummaryCard — 拜访 AI 总结 + 环比 + 承诺跟踪卡片（v2.1）
 * 挂载在客户详情页，每次拜访切换时跟随当前拜访显示
 */
import { useEffect, useRef, useState } from 'react';
import { trpc } from '@/providers/trpc';
import { Card, CardContent } from '@/components/ui/card';
import { AlertTriangle, BarChart3, Check, CheckCircle2, ClipboardList, FileText, RefreshCw, Sparkles, Target, XCircle } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';

type Evidence = { quote: string };
type SummaryJson = {
  customerSnapshot?: string;
  newNeeds?: { content: string; evidence: Evidence }[];
  attitudeChanges?: { person: string; change: string; evidence: Evidence }[];
  riskSignals?: { content: string; evidence: Evidence }[];
  stageSuggestion?: string;
  opportunitySignals?: {
    budgetConfirmed: boolean;
    budgetEvidence: string | null;
    decisionMakerInvolved: boolean;
    decisionMakerName: string | null;
    decisionMakerEvidence: string | null;
    pilotActive: boolean;
    pilotEvidence: string | null;
    purchaseTimeline: string | null;
    purchaseTimelineEvidence: string | null;
    nextAction: string;
  };
};
type DeltaJson = {
  dimensions?: Record<string, string>;
  progress?: { content: string; evidence: Evidence }[];
  stalled?: { content: string; relatedActionItemId: number | null }[];
  nextFocus?: string[];
  overallTrend?: string;
};

const DIM_LABELS: Record<string, string> = {
  '↑': 'text-green-600',
  '→': 'text-zinc-500',
  '↓': 'text-red-500',
};

export default function VisitAiSummaryCard({ visitId, customerGroupId, summaryId, canConfirm = true }: {
  visitId: number;
  customerGroupId?: number | null;
  summaryId?: number;
  canConfirm?: boolean;
}) {
  const utils = trpc.useUtils();
  const { isAdmin } = useAuth();
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const exactReview = summaryId != null;
  const summaryInput = exactReview ? { customerId: visitId, summaryId } : { customerId: visitId };
  const candidateInput = {
    sourceVisitId: visitId,
    ...(exactReview ? { sourceSummaryId: summaryId } : {}),
    status: 'pending' as const,
    limit: 20,
  };
  const { data: latest, isLoading, error } = trpc.visitAnalysis.latest.useQuery(
    summaryInput,
    {
      retry: exactReview ? false : undefined,
      refetchInterval: (q) => (!exactReview && q.state.data && !q.state.data.found ? 5000 : false),
    }
  );
  const found = latest?.found;
  useEffect(() => {
    if (exactReview && found) reviewHeading.current?.focus();
  }, [exactReview, found, summaryId]);
  const { data: running } = trpc.visitAnalysis.runningTask.useQuery(
    { customerId: visitId },
    // 只有确实有任务在跑时才轮询；无任务时保持静态，避免客户详情页常驻 3 秒打库。
    { enabled: !exactReview, refetchInterval: (q) => (q.state.data ? 3000 : false) }
  );
  const { data: items } = trpc.actionItem.listByVisit.useQuery(
    { visitId },
    { enabled: !exactReview && !!customerGroupId }
  );
  const { data: assignableUsers } = trpc.actionItem.listAssignableUsers.useQuery(undefined, { enabled: !exactReview });
  const { data: groupRoles } = trpc.actionItem.listGroupRoles.useQuery(
    { customerGroupId: customerGroupId ?? 0 },
    { enabled: !exactReview && !!customerGroupId }
  );
  const { data: candidateInbox, error: candidateError } = trpc.candidate.inbox.useQuery(
    candidateInput,
    { retry: false, enabled: canConfirm }
  );

  const confirmMut = trpc.visitAnalysis.confirm.useMutation({
    onSuccess: () => utils.visitAnalysis.latest.invalidate(summaryInput),
  });
  const regenerateMut = trpc.visitAnalysis.regenerate.useMutation({
    onSuccess: () => {
      utils.visitAnalysis.latest.invalidate({ customerId: visitId });
      utils.visitAnalysis.runningTask.invalidate({ customerId: visitId });
    },
  });
  const proposalMut = trpc.actionItem.confirmProposal.useMutation({
    onSuccess: async () => {
      await utils.actionItem.listByVisit.invalidate({ visitId });
      await utils.actionItem.myStats.invalidate();
      await utils.actionItem.listMyTasks.invalidate();
    },
  });
  const statusMut = trpc.actionItem.updateStatus.useMutation({
    onSuccess: async () => {
      await utils.actionItem.listByVisit.invalidate({ visitId });
      await utils.actionItem.myStats.invalidate();
    },
  });
  const assignMut = trpc.actionItem.assign.useMutation({
    onSuccess: async () => {
      await utils.actionItem.listByVisit.invalidate({ visitId });
      await utils.actionItem.myStats.invalidate();
      await utils.actionItem.listMyTasks.invalidate();
    },
  });
  const updateMut = trpc.actionItem.update.useMutation({
    onSuccess: async () => {
      await utils.actionItem.listByVisit.invalidate({ visitId });
      await utils.actionItem.myStats.invalidate();
      await utils.actionItem.listMyTasks.invalidate();
    },
  });
  const roleMut = trpc.actionItem.setGroupRole.useMutation({
    onSuccess: () => {
      if (customerGroupId) utils.actionItem.listGroupRoles.invalidate({ customerGroupId });
    },
  });
  const acceptAssignmentMut = trpc.actionItem.acceptAssignmentProposal.useMutation({
    onSuccess: async () => {
      await utils.actionItem.listByVisit.invalidate({ visitId });
      await utils.actionItem.myStats.invalidate();
      await utils.actionItem.listMyTasks.invalidate();
    },
  });
  const refreshCandidates = async () => {
    await utils.candidate.inbox.invalidate(candidateInput);
    await utils.actionItem.listByVisit.invalidate({ visitId });
    await utils.actionItem.myStats.invalidate();
    await utils.actionItem.listMyTasks.invalidate();
  };
  const acceptCandidateMut = trpc.candidate.accept.useMutation({ onSuccess: refreshCandidates });
  const rejectCandidateMut = trpc.candidate.reject.useMutation({ onSuccess: refreshCandidates });

  const isRunning = !exactReview && !!running;

  if (exactReview) {
    if (isLoading) return <p role="status" className="text-sm text-zinc-500">正在读取本批核对结果…</p>;
    if (error) return <p role="alert" className="text-sm text-red-700">{error.message}</p>;
    if (!found) return <p className="text-sm text-zinc-500">未找到本批核对结果。</p>;
  }

  // 无分析且不在跑 → 不渲染卡片（老数据无原稿时保持页面干净）
  if (!isRunning && !found) return null;

  const summary = (latest?.found ? latest.summary : null) as SummaryJson | null;
  const delta = (latest?.found ? latest.delta : null) as DeltaJson | null;
  const stale = latest?.found ? latest.stale : false;
  const confirmState = latest?.found ? latest.confirmState : null;

  return (
    <Card className="border-[#e4e4e7]">
      <CardContent className="p-5 space-y-4">
        {/* 标题行 */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#ed1c24]" />
            <h3 ref={reviewHeading} tabIndex={exactReview ? -1 : undefined} className="text-sm font-semibold text-[#18181b]">
              {exactReview ? '核对本批整理结果' : 'AI 拜访总结'}
            </h3>
            {confirmState === 'human_confirmed' && (
              <span className="text-xs px-2 py-0.5 bg-green-50 text-green-700 rounded-full">已人工确认</span>
            )}
            {confirmState === 'ai_generated' && (
              <span className="text-xs px-2 py-0.5 bg-amber-50 text-amber-700 rounded-full">AI 生成 · 待确认</span>
            )}
            {stale && (
              <span className="text-xs px-2 py-0.5 bg-orange-50 text-orange-700 rounded-full flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" /> 历史数据已变化，建议重新分析
              </span>
            )}
          </div>
          <div className="flex gap-2">
            {canConfirm && confirmState === 'ai_generated' && latest?.found && !isRunning && (
              <button
                onClick={() => confirmMut.mutate({ summaryId: latest.id, action: 'confirm' })}
                disabled={confirmMut.isPending}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
              >
                <Check className="w-3 h-3" /> 确认
              </button>
            )}
            {!exactReview && (
              <button
                onClick={() => regenerateMut.mutate({ customerId: visitId })}
                disabled={isRunning || regenerateMut.isPending}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-white border border-[#e4e4e7] text-[#3f3f46] rounded-lg hover:bg-black/5 disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isRunning ? 'animate-spin' : ''}`} /> 重新分析
              </button>
            )}
          </div>
        </div>

        {exactReview && !canConfirm && <p className="text-sm text-zinc-600">当前账号可以查看整理结果。确认操作需要核对权限。</p>}
        {exactReview && confirmMut.error && <p role="alert" className="text-sm text-red-700">{confirmMut.error.message}</p>}

        {/* 进行中 */}
        {isRunning && (
          <div className="flex items-center gap-3 text-sm text-[#71717a]">
            <RefreshCw className="w-4 h-4 animate-spin text-[#ed1c24]" />
            AI 正在分析本次拜访…（{running.progress}%）
          </div>
        )}

        {/* 总结主体 */}
        {summary && !isRunning && (
          <>
            {summary.customerSnapshot && (
              <p className="text-sm text-[#3f3f46] leading-relaxed">{summary.customerSnapshot}</p>
            )}
            <div className="flex flex-wrap gap-3 text-xs text-[#71717a]">
              {(summary.newNeeds?.length ?? 0) > 0 && <span>新增需求 {summary.newNeeds!.length} 条</span>}
              {(summary.riskSignals?.length ?? 0) > 0 && <span>风险信号 {summary.riskSignals!.length} 条</span>}
              {summary.stageSuggestion && <span>建议阶段：{summary.stageSuggestion}</span>}
            </div>
            {summary.opportunitySignals && (
              <div className="rounded-lg border border-[#e4e4e7] bg-[#f8fafc] p-3 space-y-2">
                <p className="text-xs font-medium text-[#3f3f46]">商机事实信号</p>
                <div className="flex flex-wrap gap-3 text-xs">
                  <span className={summary.opportunitySignals.budgetConfirmed ? 'text-green-700' : 'text-[#a1a1aa]'}>
                    {summary.opportunitySignals.budgetConfirmed ? '✓' : '?'} 预算
                  </span>
                  <span className={summary.opportunitySignals.decisionMakerInvolved ? 'text-green-700' : 'text-[#a1a1aa]'}>
                    {summary.opportunitySignals.decisionMakerInvolved ? '✓' : '?'} 决策人{summary.opportunitySignals.decisionMakerName ? `（${summary.opportunitySignals.decisionMakerName}）` : ''}
                  </span>
                  <span className={summary.opportunitySignals.pilotActive ? 'text-green-700' : 'text-[#a1a1aa]'}>
                    {summary.opportunitySignals.pilotActive ? '✓' : '?'} POC/试用
                  </span>
                  <span className={summary.opportunitySignals.purchaseTimeline ? 'text-green-700' : 'text-[#a1a1aa]'}>
                    {summary.opportunitySignals.purchaseTimeline ? `✓ 采购时间：${summary.opportunitySignals.purchaseTimeline}` : '? 采购时间'}
                  </span>
                </div>
                <p className="text-xs text-[#71717a]">建议：{summary.opportunitySignals.nextAction}</p>
              </div>
            )}
          </>
        )}

        {/* 环比 */}
        {delta && !isRunning && (
          <div className="border-t border-[#f4f4f5] pt-4 space-y-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-[#71717a]"><BarChart3 className="h-3.5 w-3.5" />与上次拜访相比</p>
            {delta.dimensions && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {Object.entries(delta.dimensions).map(([k, v]) => (
                  <span key={k} className="text-[#3f3f46]">
                    {k} <span className={`font-bold ${DIM_LABELS[v] || ''}`}>{v}</span>
                  </span>
                ))}
              </div>
            )}
            {(delta.progress?.length ?? 0) > 0 && (
              <div className="space-y-1">
                {delta.progress!.map((p, i) => (
                  <p key={i} className="flex items-start gap-1.5 text-sm text-[#166534]"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{p.content}</p>
                ))}
              </div>
            )}
            {(delta.stalled?.length ?? 0) > 0 && (
              <div className="space-y-1">
                {delta.stalled!.map((s, i) => (
                  <p key={i} className="flex items-start gap-1.5 text-sm text-[#92400e]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{s.content}</p>
                ))}
              </div>
            )}
            {(delta.nextFocus?.length ?? 0) > 0 && (
              <div className="space-y-1">
                {delta.nextFocus!.map((f, i) => (
                  <p key={i} className="flex items-start gap-1.5 text-sm text-[#1e40af]"><Target className="mt-0.5 h-4 w-4 shrink-0" />{f}</p>
                ))}
              </div>
            )}
            {delta.overallTrend && (
              <p className="text-xs text-[#71717a]">整体趋势：{delta.overallTrend}</p>
            )}
          </div>
        )}

        {/* AI只生成候选；授权人员核对原文后才会进入正式行动项 */}
        {exactReview && canConfirm && candidateError && <p role="alert" className="text-sm text-red-700">{candidateError.message}</p>}
        {canConfirm && (candidateInbox?.items.length ?? 0) > 0 && !isRunning && !(exactReview && candidateError) && (
          <div className="border-t border-[#f4f4f5] pt-4 space-y-3">
            <div>
              <p className="text-xs font-medium text-amber-700">待确认行动项候选</p>
              <p className="mt-1 text-xs text-[#71717a]">AI 建议不会直接成为正式任务，请核对证据后处理。</p>
            </div>
            {candidateInbox!.items.map((candidate) => (
              <div key={candidate.id} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-white px-2 py-0.5 text-amber-800">
                    {candidate.operation === 'create' ? '建议新建' : '建议补充证据'}
                  </span>
                  <span className="text-[#71717a]">{candidate.payload.owner === 'us' ? '我方' : '客户'}</span>
                  {candidate.payload.suggestedPriority && (
                    <span className="text-[#71717a]">优先级：{candidate.payload.suggestedPriority}</span>
                  )}
                </div>
                <p className="text-sm text-[#27272a]">{candidate.payload.content}</p>
                {candidate.payload.dueDate && (
                  <p className="text-xs text-[#71717a]">建议截止：{candidate.payload.dueDate}</p>
                )}
                <p className="rounded bg-white/80 p-2 text-xs text-[#71717a]">
                  原文证据：「{candidate.evidenceQuote}」
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => acceptCandidateMut.mutate({ candidateId: candidate.id, expectedVersion: candidate.version })}
                    disabled={acceptCandidateMut.isPending || rejectCandidateMut.isPending}
                    className="rounded bg-green-600 px-3 py-1.5 text-xs text-white hover:bg-green-700 disabled:opacity-50"
                  >
                    接受
                  </button>
                  <button
                    onClick={() => {
                      const content = window.prompt('确认或修改行动项内容', candidate.payload.content);
                      if (content == null || !content.trim()) return;
                      const dueDate = window.prompt('确认或修改截止日期（可留空，格式 YYYY-MM-DD）', candidate.payload.dueDate ?? '');
                      if (dueDate == null) return;
                      acceptCandidateMut.mutate({
                        candidateId: candidate.id,
                        expectedVersion: candidate.version,
                        editedPayload: {
                          ...candidate.payload,
                          content: content.trim(),
                          dueDate: dueDate.trim() || null,
                        },
                      });
                    }}
                    disabled={acceptCandidateMut.isPending || rejectCandidateMut.isPending}
                    className="rounded border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                  >
                    修改后接受
                  </button>
                  <button
                    onClick={() => {
                      const reason = window.prompt('请填写拒绝原因');
                      if (!reason?.trim()) return;
                      rejectCandidateMut.mutate({
                        candidateId: candidate.id,
                        expectedVersion: candidate.version,
                        reason: reason.trim(),
                      });
                    }}
                    disabled={acceptCandidateMut.isPending || rejectCandidateMut.isPending}
                    className="rounded border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    拒绝
                  </button>
                </div>
                {exactReview && acceptCandidateMut.variables?.candidateId === candidate.id && acceptCandidateMut.error && (
                  <p role="alert" className="text-sm text-red-700">{acceptCandidateMut.error.message}</p>
                )}
                {exactReview && rejectCandidateMut.variables?.candidateId === candidate.id && rejectCandidateMut.error && (
                  <p role="alert" className="text-sm text-red-700">{rejectCandidateMut.error.message}</p>
                )}
              </div>
            ))}
          </div>
        )}

        {/* 承诺跟踪 */}
        {!exactReview && items && items.length > 0 && !isRunning && (
          <div className="border-t border-[#f4f4f5] pt-4 space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-[#71717a]"><ClipboardList className="h-3.5 w-3.5" />本次拜访提取的承诺</p>
            {isAdmin && customerGroupId && (
              <div className="rounded-lg bg-zinc-50 p-3 space-y-2">
                <p className="text-xs font-medium text-zinc-600">客户角色负责人（管理员设置）</p>
                <div className="flex flex-wrap gap-2">
                  {([
                    ['sales', '销售负责人'],
                    ['technical', '技术负责人'],
                    ['project_manager', '项目负责人'],
                  ] as const).map(([role, label]) => (
                    <label key={role} className="flex items-center gap-1 text-xs text-zinc-500">
                      {label}
                      <select
                        value={groupRoles?.find((item) => item.role === role)?.userId ?? ''}
                        onChange={(event) => {
                          const userId = Number(event.target.value);
                          if (!userId) return;
                          roleMut.mutate({ customerGroupId, role, userId });
                        }}
                        disabled={roleMut.isPending}
                        className="h-8 rounded border border-zinc-200 bg-white px-2 text-xs text-zinc-700"
                      >
                        <option value="">未设置</option>
                        {(assignableUsers ?? []).map((user) => (
                          <option key={user.id} value={user.id}>
                            {user.displayName || user.username}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {items.map((item) => (
              <div key={item.id} className="flex items-start justify-between gap-2 text-sm">
                <div className="flex-1">
                  <span className="text-[#3f3f46]">
                    {item.owner === 'us' ? '我方' : '客户'} → {item.content}
                  </span>
                  {item.dueDate && (
                    <span className={`ml-2 text-xs ${item.overdueDays != null && item.overdueDays > 0 ? 'text-red-500' : 'text-[#a1a1aa]'}`}>
                      截止 {item.dueDate}
                      {item.overdueDays != null && item.overdueDays > 0 && ` · 逾期 ${item.overdueDays} 天`}
                    </span>
                  )}
                  {item.evidenceQuote && (
                    <p className="text-xs text-[#a1a1aa] mt-0.5">原文：「{item.evidenceQuote}」</p>
                  )}
                  {(item.proposedAssigneeRole || item.proposedPriority) && (
                    <div className="flex items-center gap-2 mt-1">
                      <p className="text-xs text-red-700">
                        AI建议：{item.proposedAssigneeRole || '未判断角色'}
                        {item.proposedPriority ? ` · ${item.proposedPriority}` : ''}
                        {item.assignmentProposalReason ? `（${item.assignmentProposalReason}）` : ''}
                      </p>
                      {item.proposedAssigneeRole && item.proposedPriority && (
                        <button
                          onClick={() =>
                            acceptAssignmentMut.mutate({ itemId: item.id, expectedVersion: item.version })
                          }
                          disabled={acceptAssignmentMut.isPending}
                          className="text-xs px-2 py-0.5 rounded bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          一键采用
                        </button>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 mt-2">
                    <select
                      value={item.assigneeUserId ?? ''}
                      onChange={(event) => {
                        const assigneeUserId = Number(event.target.value);
                        if (!assigneeUserId) return;
                        assignMut.mutate({
                          itemId: item.id,
                          assigneeUserId,
                          expectedVersion: item.version,
                        });
                      }}
                      disabled={assignMut.isPending}
                      className="h-8 rounded border border-zinc-200 bg-white px-2 text-xs text-zinc-700"
                    >
                      <option value="">未指派</option>
                      {(assignableUsers ?? []).map((user) => (
                        <option key={user.id} value={user.id}>
                          {user.displayName || user.username}
                        </option>
                      ))}
                    </select>
                    <select
                      value={item.priority}
                      onChange={(event) =>
                        updateMut.mutate({
                          itemId: item.id,
                          expectedVersion: item.version,
                          priority: event.target.value as 'high' | 'medium' | 'normal',
                        })
                      }
                      disabled={updateMut.isPending}
                      className="h-8 rounded border border-zinc-200 bg-white px-2 text-xs text-zinc-700"
                    >
                      <option value="high">紧急</option>
                      <option value="medium">重要</option>
                      <option value="normal">普通</option>
                    </select>
                    <input
                      type="date"
                      value={item.dueDate ?? ''}
                      onChange={(event) =>
                        updateMut.mutate({
                          itemId: item.id,
                          expectedVersion: item.version,
                          dueDate: event.target.value || null,
                        })
                      }
                      disabled={updateMut.isPending}
                      className="h-8 rounded border border-zinc-200 bg-white px-2 text-xs text-zinc-700"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {item.status === 'open' && (
                    <button
                      onClick={() => statusMut.mutate({ itemId: item.id, status: 'done', expectedVersion: item.version })}
                      className="text-xs px-2 py-1 text-green-700 bg-green-50 rounded hover:bg-green-100"
                    >
                      标记完成
                    </button>
                  )}
                  {item.status === 'done' && <span className="text-xs text-green-600">已完成</span>}
                  {item.proposedStatus && (
                    <span className="inline-flex items-center gap-1">
                      <span className="text-xs text-[#1e40af]">AI建议:{item.proposedStatus === 'done' ? '已完成' : item.proposedStatus}</span>
                      <button
                        onClick={() => proposalMut.mutate({ itemId: item.id, accept: true, expectedVersion: item.version })}
                        className="text-xs px-1.5 py-0.5 bg-red-50 text-red-700 rounded hover:bg-red-100"
                      >接受</button>
                      <button
                        onClick={() => proposalMut.mutate({ itemId: item.id, accept: false, expectedVersion: item.version })}
                        className="text-xs px-1.5 py-0.5 bg-zinc-50 text-zinc-600 rounded hover:bg-zinc-100"
                      ><XCircle className="w-3 h-3" /></button>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function TranscriptViewer({ visitId }: { visitId: number }) {
  const [open, setOpen] = useState(false);
  const { data } = trpc.visitAnalysis.transcript.useQuery(
    { customerId: visitId },
    { enabled: open }
  );
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1 text-xs text-[#ed1c24] hover:underline">
        <FileText className="w-3 h-3" /> 查看拜访原稿
      </button>
    );
  }
  return (
    <div className="mt-2 p-3 bg-[#fafafa] rounded-lg max-h-64 overflow-y-auto">
      <div className="flex justify-between items-center mb-2">
        <span className="text-xs font-medium text-[#71717a]">拜访原稿</span>
        <button onClick={() => setOpen(false)} className="text-xs text-[#a1a1aa] hover:text-[#3f3f46]">收起</button>
      </div>
      <p className="text-xs text-[#3f3f46] whitespace-pre-wrap leading-relaxed">
        {data?.found ? data.content : '该拜访暂无原稿（早期数据未存储）'}
      </p>
    </div>
  );
}
