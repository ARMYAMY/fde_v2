import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { KnowledgeSnapshot } from '@contracts/customerKnowledge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

type OverviewEntry = Pick<KnowledgeSnapshot['items'][number], 'revision' | 'value'> & { itemId: 'main' };
export type OverviewEditSnapshot = Pick<KnowledgeSnapshot, 'customerGroupId' | 'snapshotVersion'> & {
  // null means an authorized, genuinely empty slot, never a hidden or deleted item.
  entry: OverviewEntry | null;
};
type OverviewChange = Readonly<{ fieldKey: 'overview'; value: string } & (
  { operation: 'create' } |
  { operation: 'update'; itemId: 'main'; expectedVersion: number }
)>;
export type OverviewEditRequest = Readonly<{
  customerGroupId: number;
  requestId: string;
  expectedSnapshotVersion: string;
  items: readonly [OverviewChange];
}>;
export type OverviewSaveResult = { status: 'saved' } | { status: 'conflict' | 'failed'; message: string };
type Props = {
  actorId: number;
  editEpoch: string;
  canWrite: boolean;
  snapshot: OverviewEditSnapshot;
  onSave: (request: OverviewEditRequest) => Promise<OverviewSaveResult>;
  onCheckReceipt: (request: OverviewEditRequest) => Promise<'saved' | 'not_found'>;
};

// The host owns authorization, receipt semantics and refreshing the real snapshot.
export function OverviewKnowledgeEditor(props: Props) {
  return <OverviewEditorSession key={JSON.stringify([props.actorId, props.snapshot.customerGroupId, props.editEpoch])} {...props} />;
}

function copySnapshot(snapshot: OverviewEditSnapshot): OverviewEditSnapshot {
  return { ...snapshot, entry: snapshot.entry ? { ...snapshot.entry } : null };
}

function OverviewEditorSession({ snapshot, canWrite, onSave, onCheckReceipt }: Props) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const active = useRef(false);
  const generation = useRef(0);
  const locked = useRef(false);
  const accessChanged = useRef(false);
  const [editing, setEditing] = useState(false);
  const [base, setBase] = useState(() => copySnapshot(snapshot));
  const [value, setValue] = useState('');
  const [request, setRequest] = useState<OverviewEditRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [problem, setProblem] = useState('');
  const [savedVersion, setSavedVersion] = useState<string | null>(null);
  const stale = base.snapshotVersion !== snapshot.snapshotVersion ||
    JSON.stringify(base.entry) !== JSON.stringify(snapshot.entry);

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; generation.current += 1; };
  }, []);
  useLayoutEffect(() => {
    // Losing write access can race with a committed request. Keep its identity
    // for receipt recovery if the host later grants access again.
    if (locked.current) accessChanged.current = true;
  }, [canWrite]);

  function begin() {
    generation.current += 1;
    setBase(copySnapshot(snapshot));
    setValue(snapshot.entry?.value ?? '');
    setRequest(null); setUncertain(false); setConflict(false);
    setProblem(''); setInvalid(false); setEditing(true);
  }

  function cancel() {
    if (locked.current || uncertain) return;
    generation.current += 1;
    setEditing(false); setValue(''); setRequest(null); setProblem('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || !canWrite || (!uncertain && (stale || conflict))) return;
    const text = value.trim();
    if (!text || text.length > 5000) {
      setInvalid(true); setProblem('请填写 1–5000 字的客户总览，不能直接清空。');
      input.current?.focus();
      return;
    }
    const change: OverviewChange = Object.freeze(base.entry
      ? { fieldKey: 'overview', operation: 'update', itemId: 'main', expectedVersion: base.entry.revision, value: text }
      : { fieldKey: 'overview', operation: 'create', value: text });
    const payload: OverviewEditRequest = request ?? Object.freeze({
      customerGroupId: base.customerGroupId, requestId: crypto.randomUUID(),
      expectedSnapshotVersion: base.snapshotVersion,
      items: Object.freeze([change] as const),
    });
    setRequest(payload);
    accessChanged.current = false;
    locked.current = true; setBusy(true); setProblem(''); setInvalid(false);
    const turn = generation.current;
    const current = () => active.current && generation.current === turn;
    try {
      let result: OverviewSaveResult;
      if (uncertain) {
        const receipt = await onCheckReceipt(payload);
        if (!current()) return;
        if (accessChanged.current) {
          setUncertain(true); setProblem('维护资格已变化，输入已保留，请核对原保存结果。'); return;
        }
        result = receipt === 'saved' ? { status: 'saved' } : await onSave(payload);
      } else result = await onSave(payload);
      if (!current()) return;
      if (accessChanged.current) {
        setUncertain(true); setProblem('维护资格已变化，输入已保留，请核对原保存结果。'); return;
      }
      setUncertain(false);
      if (result.status === 'saved') {
        setSavedVersion(payload.expectedSnapshotVersion);
        setEditing(false); setValue(''); setRequest(null);
      } else {
        setConflict(result.status === 'conflict');
        setProblem(result.message);
      }
    } catch {
      if (!current()) return;
      setUncertain(true);
      setProblem('暂未确认保存结果，输入已保留。请核对原请求后重试。');
    } finally {
      if (current()) { locked.current = false; setBusy(false); }
    }
  }

  const waitingForRead = savedVersion !== null && savedVersion === snapshot.snapshotVersion;
  if (!editing) return <div className="min-w-0 space-y-2">
    {savedVersion !== null && <p role="status" className="text-sm text-zinc-500">
      {waitingForRead ? '保存结果已确认，等待读取最新总览。' : '客户总览已保存。'}
    </p>}
    {!waitingForRead && <p className="whitespace-pre-wrap break-words text-sm">{snapshot.entry?.value || '尚未记录客户总览。'}</p>}
    {canWrite && <Button type="button" variant="outline" size="sm" disabled={waitingForRead} onClick={begin}>
      {snapshot.entry ? '编辑总览' : '补充总览'}
    </Button>}
  </div>;

  return <form noValidate aria-labelledby={`${id}-title`} onSubmit={event => void submit(event)} className="min-w-0 space-y-2">
    <label id={`${id}-title`} htmlFor={`${id}-text`} className="text-sm font-medium">编辑客户总览</label>
    <p id={`${id}-help`} className="text-xs text-zinc-500">填写 1–5000 字。保存失败或发生冲突时保留输入；取消不会提交。</p>
    <Textarea ref={input} id={`${id}-text`} name="overview" rows={5} required maxLength={5000}
      autoFocus value={value} disabled={busy || !canWrite || uncertain}
      aria-invalid={invalid} aria-describedby={`${id}-help${problem ? ` ${id}-problem` : ''}`}
      onChange={event => {
        setValue(event.target.value); setInvalid(false); setProblem(''); setRequest(null);
      }} className="min-w-0 resize-y text-base" />
    {!canWrite && <p role="alert" className="text-sm text-red-600">当前账号已无法维护该客户，输入已保留。</p>}
    {(stale || conflict) && <div className="space-y-2 rounded-md border p-3 text-sm">
      <p role="status">客户档案已变化，请核对保留的输入与最新总览。</p>
      <p className="whitespace-pre-wrap break-words">{snapshot.entry?.value || '当前总览为空。'}</p>
      <Button type="button" size="sm" variant="outline" disabled={busy || uncertain || !stale || !canWrite} onClick={() => {
        setBase(copySnapshot(snapshot)); setConflict(false); setRequest(null); setProblem('');
      }}>已核对最新总览，保留输入</Button>
    </div>}
    {problem && <p id={`${id}-problem`} role="alert" className="break-words text-sm text-red-600">{problem}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" size="sm" disabled={busy || !canWrite || (!uncertain && (stale || conflict))}>
        {busy ? '正在核对保存…' : uncertain ? '核对原请求并重试' : '保存总览'}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy || uncertain} onClick={cancel}>取消</Button>
    </div>
  </form>;
}
