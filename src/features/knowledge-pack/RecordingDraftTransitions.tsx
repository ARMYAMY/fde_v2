import { useEffect, useRef, useState } from 'react';
import { trpc } from '@/providers/trpc';
import { useConfirm } from '@/components/common/AppConfirm';
import { Button } from '@/components/ui/button';
import { DraftArchiveControls } from './DraftArchiveControls';
import { archiveDraft, commitDraftFiles, hydrateDraft, readArchivedDraft } from './draftArchive';
import { hasDraftContent, initialState, LEGACY_DRAFT_KEY, normalizeDraft, readDraft, saveState } from './recordingDraft';
import type { RecordingDraft } from './recordingDraft';
import type { NewVisitContext } from './newVisitContext';

export function RecordingDraftTransitions({ userId, state, context, contextKey, blocked: parentBlocked, onReplace, onBusy }: {
  userId: number;
  state: RecordingDraft;
  context: NewVisitContext | null;
  contextKey: string;
  blocked: boolean;
  onReplace: (draft: RecordingDraft) => void;
  onBusy: (busy: boolean) => void;
}) {
  const blocked = parentBlocked || state.textFileStatus === 'reading';
  const utils = trpc.useUtils();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [legacy, setLegacy] = useState(() => Boolean(readDraft(LEGACY_DRAFT_KEY)));
  const current = useRef(state);
  useEffect(() => { current.current = state; }, [state]);
  const mounted = useRef(true);
  const lock = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function identity(groupId: number) {
    if (!Number.isSafeInteger(groupId) || groupId < 1) throw Error('草稿客户编号无效，请返回客户总览重新选择。');
    const master = await utils.client.customerGroup.getMaster.query({ groupId });
    if (!master) throw Error('客户不存在，请返回客户总览重新选择。');
    const directory = await utils.client.customerGroup.directory.query();
    const group = directory.find(item => item.id === groupId);
    if (!group) throw Error('当前目录无法找到该客户，请重新加载。');
    return { customerGroupId: group.id, customerName: group.name, customerIndustry: group.industry ?? '' };
  }

  async function commit(next: RecordingDraft) {
    if (!mounted.current) return false;
    const draft = await hydrateDraft(userId, next);
    if (!mounted.current) return false;
    const saved = await commitDraftFiles(userId, draft, next => {
      if (!mounted.current) return false;
      if (!saveState(userId, next)) throw Error('浏览器无法保存切换后的草稿，当前草稿和材料已保留，请释放存储空间后重试。');
      return true;
    });
    if (!saved) return false;
    onReplace(saved);
    return true;
  }

  async function protectCurrent() {
    const draft = current.current;
    if (draft.step !== 'saved' && hasDraftContent(draft)) {
      await archiveDraft(userId, await hydrateDraft(userId, draft));
    }
  }

  async function restore(draft: RecordingDraft | string) {
    if (lock.current || busy || blocked) return false;
    lock.current = true;
    setBusy(true); onBusy(true); setError('');
    try {
      if (typeof draft === 'string') {
        const saved = await readArchivedDraft(userId, draft);
        if (!mounted.current) return false;
        if (!saved) throw Error('未找到此草稿，请重新加载归档清单。');
        draft = saved.state;
      }
      const accepted = await confirm({ title: '恢复拜访草稿？',
        description: '先归档保留当前草稿，再恢复所选草稿的客户、材料和已有核对结果。',
        confirmLabel: '归档并恢复', cancelLabel: '继续当前草稿' });
      if (!accepted || !mounted.current) return false;
      if (draft.customerGroupId != null) await identity(draft.customerGroupId);
      const restored = normalizeDraft(await hydrateDraft(userId, draft)).state;
      await protectCurrent();
      return await commit({ ...restored, handledContextKey: contextKey });
    } finally {
      lock.current = false;
      if (mounted.current) { setBusy(false); onBusy(false); }
    }
  }

  const [applyContext] = useState(() => async (active: () => boolean) => {
    if (!context) return;
    lock.current = true;
    setBusy(true); onBusy(true); setError('');
    try {
      const previous = current.current;
      const handled = previous.handledContextKey === contextKey;
      const groupId = handled ? previous.customerGroupId : context.customerGroupId;
      if (groupId == null) return;
      const customer = await identity(groupId);
      if (!active() || handled) return;
      if (previous.customerGroupId === customer.customerGroupId && previous.step !== 'saved') {
        await commit({ ...previous, customerName: customer.customerName, handledContextKey: contextKey,
          returnTo: context.returnTo });
        return;
      }
      if (previous.step !== 'saved' && hasDraftContent(previous)) {
        const accepted = await confirm({ title: '切换拜访草稿？', description: `当前有${previous.customerName || '未命名客户'}的草稿。确认后先归档保留客户、材料和已有核对结果，再为${customer.customerName}开始新拜访。`, confirmLabel: '归档并切换', cancelLabel: '继续原草稿' });
        if (!active()) return;
        if (!accepted) { await commit({ ...previous, handledContextKey: contextKey }); return; }
        await protectCurrent();
      }
      if (active()) await commit({ ...initialState, ...customer, returnTo: context.returnTo, handledContextKey: contextKey });
    } catch (failure) {
      if (active()) setError(failure instanceof Error ? failure.message : '客户上下文读取失败，原草稿已保留。');
    } finally {
      lock.current = false;
      if (active()) { setBusy(false); onBusy(false); }
    }
  });

  useEffect(() => {
    let active = true;
    void applyContext(() => active);
    return () => { active = false; };
  }, [applyContext, retry]);

  async function continueCurrent() {
    if (lock.current || busy || blocked) return;
    lock.current = true;
    setBusy(true); onBusy(true); setError('');
    try {
      await commit({ ...current.current, handledContextKey: contextKey });
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '当前草稿暂时无法保存，请重试。');
    } finally {
      lock.current = false;
      if (mounted.current) { setBusy(false); onBusy(false); }
    }
  }

  async function importLegacy() {
    const legacyRaw = localStorage.getItem(LEGACY_DRAFT_KEY);
    const prior = readDraft(LEGACY_DRAFT_KEY);
    if (!prior || busy || blocked) return;
    try {
      const restored = await restore(normalizeDraft(prior).state);
      if (restored && mounted.current) {
        if (localStorage.getItem(LEGACY_DRAFT_KEY) === legacyRaw) localStorage.removeItem(LEGACY_DRAFT_KEY);
        setLegacy(false);
      }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '导入失败，原草稿已保留。');
    }
  }

  return <section className="space-y-3" aria-label="拜访草稿">
    {busy && <p role="status" className="text-sm text-zinc-500">正在读取并保护草稿材料…</p>}
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      {error}
      {context && <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || blocked} onClick={() => { if (!lock.current && !blocked) setRetry(value => value + 1); }}>重新读取客户</Button>
        <Button size="sm" variant="outline" disabled={busy || blocked} onClick={() => void continueCurrent()}>继续当前草稿</Button>
      </div>}
    </div>}
    {legacy && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <p>此浏览器有一份归属未知的旧草稿。仅在确认属于当前账号时导入。旧版仅保存提取正文和已有结果，原音频及原文件需重新选择。</p>
      <Button className="mt-2" size="sm" variant="outline" disabled={busy || blocked} onClick={() => void importLegacy()}>导入此浏览器旧草稿</Button>
    </div>}
    <DraftArchiveControls userId={userId} disabled={busy || blocked} onRestore={async id => { await restore(id); }} />
  </section>;
}
