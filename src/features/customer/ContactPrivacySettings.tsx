import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { getQueryKey } from '@trpc/react-query';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNotify } from '@/components/common/AppNotifications';
import { useConfirm } from '@/components/common/AppConfirm';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import type { ContactPrivacyState as Privacy, SetContactPrivacyInput as Change } from '@contracts/customerContactPrivacy';

const contentNamespaces = new Set([
  'customer', 'customerGroup', 'stakeholder', 'pocScenario', 'painPoint', 'aiOpportunity',
  'talkTrack', 'faqItem', 'riskItem', 'openQuestion', 'aggregate', 'knowledgeBase', 'candidate',
  'visitAnalysis', 'visitAnalysisHistory', 'visitBrief', 'actionItem', 'weeklyProgress',
  'weeklyReport', 'milestone', 'accessRequest',
]);
type ContentSync = { signature: string; refresh: Promise<void> };
const synchronized = new WeakMap<QueryClient, Map<string, ContentSync>>();

// Keep the observed version across a parent master query's reset/unmount. Both
// remote policy reads and local saves share this marker, including the first read.
function refreshContactContent(cache: QueryClient, scope: string, groupId: number, privacy: Privacy) {
  const versions = synchronized.get(cache) ?? new Map<string, ContentSync>();
  synchronized.set(cache, versions);
  const signature = JSON.stringify([privacy.version, privacy.anonymous]);
  const previous = versions.get(scope);
  if (previous?.signature === signature) return previous.refresh;
  const current = { signature, refresh: Promise.resolve() };
  versions.set(scope, current);
  const settingPath = JSON.stringify(getQueryKey(trpc.customerGroup.getContactPrivacy)[0]);
  const queries = cache.getQueryCache().findAll();
  function matchesCurrentMaster(query: { queryKey: readonly unknown[]; state: { data: unknown } }) {
    const path = query.queryKey[0];
    const data = query.state.data as { id?: number; contactPrivacy?: Pick<Privacy, 'anonymous' | 'version'> } | undefined;
    const key = query.queryKey[1] as { input?: { groupId?: number } } | undefined;
    return Array.isArray(path) && path[0] === 'customerGroup' && path[1] === 'getMaster'
      && (data?.id ?? key?.input?.groupId) === groupId
      && data?.contactPrivacy?.anonymous === privacy.anonymous && data?.contactPrivacy?.version === privacy.version;
  }
  const knownCurrent = queries.some(matchesCurrentMaster);
  const selected = new Set(queries.filter(query => {
    const path = query.queryKey[0];
    if (!Array.isArray(path) || typeof path[0] !== 'string' || !contentNamespaces.has(path[0]) ||
        JSON.stringify(path) === settingPath) return false;
    // This is the internal member directory used by owner-transfer dialogs,
    // not customer contact content. Keep its options and in-flight selection.
    if (path[0] === 'actionItem' && path[1] === 'listAssignableUsers') return false;
    // Preserve a first-load failure. An unfinished request is safe to retain only
    // when this customer's master proves it was read under the current policy.
    if (!previous && query.state.status === 'error') return false;
    if (!previous && knownCurrent && (query.state.status !== 'success' || query.state.data === undefined)) return false;
    // A master already projected under this exact policy is safe to retain,
    // including its mounted dialogs and module failure/retry state.
    return !matchesCurrentMaster(query);
  }).map(query => query.queryHash));
  // Freeze the chosen identities: reset changes a successful query to pending.
  const filter = { predicate: (query: { queryHash: string }) => selected.has(query.queryHash) };
  current.refresh = (async () => {
    await cache.cancelQueries(filter);
    if (versions.get(scope) !== current) return;
    await cache.resetQueries(filter);
  })();
  return current.refresh;
}

export default function ContactPrivacySettings({ groupId }: { groupId: number }) {
  const { user } = useAuth();
  const scope = `${user?.id}:${groupId}`;
  return <PrivacySetting key={scope} groupId={groupId} scope={scope} />;
}

function PrivacySetting({ groupId, scope }: { groupId: number; scope: string }) {
  const cache = useQueryClient();
  const query = trpc.customerGroup.getContactPrivacy.useQuery({ groupId }, { retry: false, staleTime: 0 });
  const privacy = query.data;
  useLayoutEffect(() => {
    if (privacy) void refreshContactContent(cache, scope, groupId, privacy);
  }, [cache, scope, groupId, privacy]);
  if (!privacy) return <div className="text-xs text-zinc-500">
    {query.error ? <><p role="alert">联系人姓名设置读取失败：{query.error.message}</p>
      <Button type="button" size="sm" variant="link" onClick={() => void query.refetch()}>重新读取姓名设置</Button></>
      : <p role="status">正在读取联系人姓名设置…</p>}
  </div>;
  return <div className="min-w-0 space-y-1">
    {query.error && <div className="text-xs text-zinc-500"><p role="alert">最新姓名设置尚未核对：{query.error.message}</p>
      <Button type="button" size="sm" variant="link" onClick={() => void query.refetch()}>重新读取姓名设置</Button></div>}
    {!privacy.canManage || privacy.ownerUserId === null
      ? <p className="text-xs text-zinc-500">联系人姓名：{privacy.anonymous ? '匿名显示' : '完整显示'}，由主档负责人设置</p>
      : <PrivacyEditor key={privacy.ownerUserId} groupId={groupId} scope={scope} privacy={privacy}
        reload={async () => {
          const result = await query.refetch();
          if (result.error || !result.data) throw result.error ?? new Error('暂时无法核对姓名设置');
          return result.data;
        }} />}
  </div>;
}

function PrivacyEditor({ groupId, scope, privacy, reload }: {
  groupId: number; scope: string; privacy: Privacy; reload: () => Promise<Privacy>;
}) {
  const [change, setChange] = useState<Change | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [needsRead, setNeedsRead] = useState(false);
  const [problem, setProblem] = useState('');
  const active = useRef(true);
  const pendingConfirmation = useRef<AbortController | null>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; pendingConfirmation.current?.abort(); };
  }, []);
  useEffect(() => () => { pendingConfirmation.current?.abort(); }, [privacy.version]);
  const mutation = trpc.customerGroup.setContactPrivacy.useMutation();
  const utils = trpc.useUtils();
  const cache = useQueryClient();
  const notify = useNotify();
  const confirmDialog = useConfirm();
  const selected = change?.anonymous ?? privacy.anonymous;
  const conflict = change !== null && (change.expectedVersion !== privacy.version || change.expectedOwnerUserId !== privacy.ownerUserId);

  function choose(anonymous: boolean) {
    if (busy || privacy.ownerUserId === null) return;
    setChange(anonymous === privacy.anonymous && !needsRead ? null : {
      groupId, anonymous, expectedVersion: privacy.version,
      expectedOwnerUserId: privacy.ownerUserId, operationId: crypto.randomUUID(),
    });
    setProblem('');
  }

  async function prepareResult(result: Privacy) {
    const queryKey = getQueryKey(trpc.customerGroup.getContactPrivacy, { groupId }, 'query');
    const newerIsKnown = () => (cache.getQueryData<Privacy>(queryKey)?.version ?? result.version) > result.version;
    if (!active.current || newerIsKnown()) return false;
    await cache.cancelQueries({ queryKey });
    return active.current && !newerIsKnown();
  }

  async function finish(result: Privacy, checked = false) {
    if (!(await prepareResult(result))) return;
    const refresh = refreshContactContent(cache, scope, groupId, result);
    utils.customerGroup.getContactPrivacy.setData({ groupId }, result);
    setChange(null); setNeedsRead(false); setProblem('');
    await refresh;
    notify.success(checked ? '已核对联系人姓名设置' : '联系人姓名设置已保存', result.anonymous ? '所有查看者均按匿名显示' : '有查看权限的人可看到已保存的姓名');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!change || busy || conflict || pendingConfirmation.current) return;
    const input = change;
    const confirmation = new AbortController();
    pendingConfirmation.current = confirmation;
    setBusy(true); setConfirming(true); setProblem('');
    try {
      const confirmed = await confirmDialog({
        title: '切换联系人姓名显示？',
        description: '切换会刷新当前客户页，未保存的业务编辑将丢失。请先保存或取消其他编辑。',
        cancelLabel: '返回处理编辑',
        confirmLabel: '放弃未保存编辑并切换',
        tone: 'danger',
        signal: confirmation.signal,
      });
      if (!confirmed || !active.current || confirmation.signal.aborted) return;
      setConfirming(false);
      if (needsRead) {
        const current = await reload();
        if (!active.current) return;
        if (current.version !== input.expectedVersion || current.ownerUserId !== input.expectedOwnerUserId || !current.canManage) {
          if (current.anonymous === input.anonymous && current.canManage) await finish(current, true);
          else setProblem('设置或负责人已变化，请核对最新设置后再保存。');
          return;
        }
      }
      const result = await mutation.mutateAsync(input);
      if (!active.current) return;
      if (result.anonymous !== input.anonymous) {
        if (!(await prepareResult(result))) return;
        utils.customerGroup.getContactPrivacy.setData({ groupId }, result);
        setProblem('该操作已有结果，当前设置又有更新，请核对后再保存。');
        return;
      }
      await finish(result);
    } catch (error) {
      if (!active.current) return;
      setNeedsRead(true);
      setProblem(error instanceof Error ? error.message : '未能确认保存结果');
      // A lost response may follow a committed write. Read before permitting the
      // same operation to be retried, and never overwrite a newer setting.
      const current = await reload().catch(() => null);
      if (active.current && current && current.version !== input.expectedVersion &&
          current.anonymous === input.anonymous && current.canManage) await finish(current, true);
    } finally {
      if (pendingConfirmation.current === confirmation) pendingConfirmation.current = null;
      if (active.current) { setBusy(false); setConfirming(false); }
    }
  }

  return <form aria-label="联系人姓名设置" onSubmit={event => void submit(event)} className="min-w-0 space-y-1 text-xs">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-zinc-700">
        <input type="checkbox" name="contactAnonymous" checked={selected} disabled={busy}
          onChange={event => choose(event.target.checked)}
          className="size-4 accent-red-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
          aria-describedby={`contact-privacy-help-${groupId}`} />
        联系人姓名匿名
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={busy || !change || conflict}>
        {busy ? confirming ? '等待确认…' : '正在保存…' : needsRead ? '核对并重试保存' : '保存姓名设置'}
      </Button>
      {conflict && <Button type="button" size="sm" variant="link" disabled={busy}
        onClick={() => choose(selected)}>按最新设置重新核对</Button>}
    </div>
    <p id={`contact-privacy-help-${groupId}`} className="text-zinc-500">开启后，所有有查看权限的人都只看到姓氏；关闭后显示已保存的姓名。</p>
    <p className="text-zinc-500">历史姓名若已打码，需补全后才能显示全名。</p>
    {privacy.anonymous && <p className="text-zinc-500">修改已匿名的联系人内容前，请先关闭匿名。</p>}
    {(problem || conflict) && <p role="alert" className="text-red-600">{problem || '设置已更新，你的选择尚未保存。请核对最新设置。'}</p>}
  </form>;
}
