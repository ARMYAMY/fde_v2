import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { listArchivedDrafts, readArchivedDraft } from './draftArchive';
import type { ArchivedDraft } from './draftArchive';
import type { RecordingDraft } from './recordingDraft';

interface Props {
  userId: number;
  disabled: boolean;
  onRestore: (draft: RecordingDraft) => Promise<void>;
}

export function DraftArchiveControls(props: Props) {
  return <DraftArchiveList key={props.userId} {...props} />;
}

function DraftArchiveList({ userId, disabled, onRestore }: Props) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [drafts, setDrafts] = useState<ArchivedDraft[]>([]);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState('');
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function load() {
    if (disabled || locked.current) return;
    locked.current = true;
    setExpanded(true); setLoading(true); setError('');
    try {
      const saved = await listArchivedDrafts(userId);
      if (mounted.current) setDrafts(saved);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '归档清单读取失败，请重新加载。');
    } finally {
      locked.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  async function restore(id: string) {
    if (disabled || locked.current) return;
    locked.current = true;
    setRestoring(id); setError('');
    try {
      const saved = await readArchivedDraft(userId, id);
      if (!mounted.current) return;
      if (!saved) throw Error('未找到此草稿，请重新加载归档清单。');
      await onRestore(saved.state);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '恢复失败，当前草稿已保留。');
    } finally {
      locked.current = false;
      if (mounted.current) setRestoring(null);
    }
  }

  const busy = loading || restoring !== null;
  return <div className="min-w-0 space-y-3">
    <Button type="button" size="sm" variant="outline" disabled={disabled || busy}
      aria-expanded={expanded} aria-controls={panelId}
      onClick={() => { if (expanded) setExpanded(false); else void load(); }}>
      已归档草稿
    </Button>
    {expanded && <div id={panelId} role="region" aria-label="已归档草稿清单" className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3">
      {loading && <p role="status" className="text-sm text-zinc-500">正在读取归档草稿…</p>}
      {error && <p role="alert" className="break-words text-sm text-red-700">{error}</p>}
      {!loading && !error && drafts.length === 0 && <p className="text-sm text-zinc-500">当前账号暂无归档草稿。</p>}
      {drafts.map(draft => {
        const name = draft.state.customerName.trim() || '未命名草稿';
        return <article key={draft.id} aria-label={name} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-zinc-100 p-3">
          <div className="min-w-0 flex-1 basis-40">
            <p className="break-words text-sm font-medium text-zinc-900">{name}</p>
            <p className="text-xs text-zinc-500">{new Date(draft.savedAt).toLocaleString('zh-CN')}</p>
          </div>
          <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => void restore(draft.id)}>
            {restoring === draft.id ? '正在恢复…' : '恢复草稿'}
          </Button>
        </article>;
      })}
      <Button type="button" size="sm" variant="ghost" disabled={disabled || busy} onClick={() => void load()}>重新加载归档</Button>
    </div>}
  </div>;
}
