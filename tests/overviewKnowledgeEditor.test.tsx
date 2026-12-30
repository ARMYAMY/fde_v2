// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OverviewKnowledgeEditor } from '../src/features/customer/OverviewKnowledgeEditor';
import type { OverviewEditRequest, OverviewEditSnapshot, OverviewSaveResult } from '../src/features/customer/OverviewKnowledgeEditor';

type Props = ComponentProps<typeof OverviewKnowledgeEditor>;
const onSave = vi.fn<(request: OverviewEditRequest) => Promise<OverviewSaveResult>>();
const onCheckReceipt = vi.fn<(request: OverviewEditRequest) => Promise<'saved' | 'not_found'>>();
let host: HTMLDivElement, root: Root, props: Props;

function snapshot(version = 'snapshot-3', value = '已确认的原总览', revision = 3): OverviewEditSnapshot {
  return { customerGroupId: 11, snapshotVersion: version, entry: { itemId: 'main', revision, value } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function mount(changes: Partial<Props> = {}) {
  props = { ...props, ...changes };
  await act(async () => root.render(<OverviewKnowledgeEditor {...props} />));
}

function button(text: string) {
  const result = Array.from(host.querySelectorAll('button')).find(element => element.textContent === text);
  if (!result) throw Error(`Missing button: ${text}`);
  return result;
}

function textarea() {
  const result = host.querySelector('textarea');
  if (!result) throw Error('Missing overview input');
  return result;
}

async function click(text: string) {
  await act(async () => button(text).click());
}

async function fill(value: string) {
  await act(async () => {
    const input = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submit(count = 1) {
  const form = host.querySelector('form');
  if (!form) throw Error('Missing overview form');
  await act(async () => {
    for (let index = 0; index < count; index += 1) {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  });
}

function switchSession(change: 'account' | 'customer' | 'epoch'): Partial<Props> {
  return {
    snapshot: { ...snapshot(), customerGroupId: change === 'customer' ? 12 : 11 },
    ...(change === 'account' ? { actorId: 8 } : change === 'epoch' ? { editEpoch: 'privacy-2' } : {}),
  };
}

beforeEach(() => {
  onSave.mockReset().mockResolvedValue({ status: 'saved' });
  onCheckReceipt.mockReset().mockResolvedValue('saved');
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  props = { actorId: 7, editEpoch: 'privacy-1', canWrite: true, snapshot: snapshot(), onSave, onCheckReceipt };
  host = document.createElement('div'); document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks();
});

it('creates only an explicitly empty overview slot and waits for the authoritative read after saving', async () => {
  await mount({ snapshot: { customerGroupId: 11, snapshotVersion: 'empty-slot', entry: null } });
  expect(host.textContent).toContain('尚未记录客户总览。');
  await click('补充总览');
  expect(textarea().value).toBe('');
  await fill('  首次人工登记的客户背景。\n');
  await click('保存总览');
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    customerGroupId: 11, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    expectedSnapshotVersion: 'empty-slot',
    items: [{ fieldKey: 'overview', operation: 'create', value: '首次人工登记的客户背景。' }],
  });
  expect(onCheckReceipt).not.toHaveBeenCalled();
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).toContain('保存结果已确认，等待读取最新总览。');
  expect(button('补充总览').disabled).toBe(true);
  await mount({ snapshot: snapshot('snapshot-1', '首次人工登记的客户背景。', 1) });
  expect(host.textContent).toContain('首次人工登记的客户背景。');
  expect(host.textContent).not.toContain('等待读取');
  expect(button('编辑总览').disabled).toBe(false);
});

it('updates main with the captured snapshot and revision, trims text and supplies no source or actor fields', async () => {
  await mount(); await click('编辑总览');
  expect(textarea().value).toBe('已确认的原总览');
  await fill(' \n 客户已确认的新总览。 \t');
  await click('保存总览');
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    customerGroupId: 11, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    expectedSnapshotVersion: 'snapshot-3',
    items: [{ fieldKey: 'overview', operation: 'update', itemId: 'main', expectedVersion: 3, value: '客户已确认的新总览。' }],
  });
  expect(props.snapshot.entry?.value).toBe('已确认的原总览');
});

it.each([
  ['empty', ''], ['whitespace', ' \n\t '], ['overlong', '文'.repeat(5001)],
])('keeps %s input and rejects it without writing or interpreting it as removal', async (_label, value) => {
  await mount(); await click('编辑总览'); await fill(value);
  await submit();
  expect(onSave).not.toHaveBeenCalled();
  expect(onCheckReceipt).not.toHaveBeenCalled();
  expect(textarea().value).toBe(value);
  expect(textarea().getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(textarea());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('1–5000');
});

it('accepts the 5000-character boundary after trimming surrounding whitespace', async () => {
  const value = '文'.repeat(5000);
  await mount(); await click('编辑总览'); await fill(` ${value}\n`);
  await submit();
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave.mock.calls[0][0].items[0].value).toBe(value);
});

it('keeps a known failed save editable and allocates a new request after the user changes the draft', async () => {
  onSave.mockResolvedValueOnce({ status: 'failed', message: '本次未提交，请修改后重试。' });
  await mount(); await click('编辑总览'); await fill('第一份人工稿'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  expect(textarea().value).toBe('第一份人工稿');
  expect(textarea().disabled).toBe(false);
  expect(host.textContent).toContain('本次未提交，请修改后重试。');
  await fill('修改后的人工稿'); await click('保存总览');
  const second = onSave.mock.calls[1][0];
  expect(second.requestId).not.toBe(first.requestId);
  expect(second.items[0].value).toBe('修改后的人工稿');
  expect(onCheckReceipt).not.toHaveBeenCalled();
});

it('reuses the original request when a known failed save is retried without changing the input', async () => {
  onSave.mockResolvedValueOnce({ status: 'failed', message: '事务已回滚。' });
  await mount(); await click('编辑总览'); await fill('保留同一份稿'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  await click('保存总览');
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave.mock.calls[1][0]).toBe(first);
});

it('requires a new snapshot and explicit comparison after conflict before submitting a new operation', async () => {
  onSave.mockResolvedValueOnce({ status: 'conflict', message: '另一会话已更新。' });
  await mount(); await click('编辑总览'); await fill('我保留的人工稿'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  expect(textarea().value).toBe('我保留的人工稿');
  expect(button('保存总览').disabled).toBe(true);
  expect(button('已核对最新总览，保留输入').disabled).toBe(true);
  await submit();
  expect(onSave).toHaveBeenCalledTimes(1);
  await mount({ snapshot: snapshot('snapshot-4', '另一会话确认的新值', 4) });
  expect(textarea().value).toBe('我保留的人工稿');
  expect(host.textContent).toContain('另一会话确认的新值');
  expect(button('保存总览').disabled).toBe(true);
  await submit();
  expect(onSave).toHaveBeenCalledTimes(1);
  await click('已核对最新总览，保留输入');
  expect(textarea().value).toBe('我保留的人工稿');
  expect(button('保存总览').disabled).toBe(false);
  await click('保存总览');
  const second = onSave.mock.calls[1][0];
  expect(second.requestId).not.toBe(first.requestId);
  expect(second.expectedSnapshotVersion).toBe('snapshot-4');
  expect(second.items).toEqual([{ fieldKey: 'overview', operation: 'update', itemId: 'main', expectedVersion: 4, value: '我保留的人工稿' }]);
});

it('preserves the draft on background refresh and blocks an unreviewed stale submission', async () => {
  await mount(); await click('编辑总览'); await fill('仍在输入的本地稿');
  await mount({ snapshot: snapshot('snapshot-4', '后台读取的新值', 4) });
  expect(textarea().value).toBe('仍在输入的本地稿');
  expect(host.textContent).toContain('后台读取的新值');
  expect(button('保存总览').disabled).toBe(true);
  await submit();
  expect(onSave).not.toHaveBeenCalled();
});

it('sends only one request for synchronous duplicate form submissions', async () => {
  const pending = deferred<OverviewSaveResult>();
  onSave.mockReturnValueOnce(pending.promise);
  await mount(); await click('编辑总览'); await fill('避免重复保存'); await submit(2);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(textarea().disabled).toBe(true);
  expect(button('正在核对保存…').disabled).toBe(true);
  await act(async () => pending.resolve({ status: 'saved' }));
  expect(host.querySelector('form')).toBeNull();
  expect(onCheckReceipt).not.toHaveBeenCalled();
});

it('freezes an uncertain request and confirms its receipt without sending a second save', async () => {
  onSave.mockRejectedValueOnce(new Error('response lost'));
  await mount(); await click('编辑总览'); await fill(' 待确认的原始输入 '); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  expect(Object.isFrozen(first)).toBe(true);
  expect(Object.isFrozen(first.items)).toBe(true);
  expect(Object.isFrozen(first.items[0])).toBe(true);
  expect(textarea().value).toBe(' 待确认的原始输入 ');
  expect(textarea().disabled).toBe(true);
  expect(button('取消').disabled).toBe(true);
  await click('核对原请求并重试');
  expect(onCheckReceipt).toHaveBeenCalledTimes(1);
  expect(onCheckReceipt.mock.calls[0][0]).toBe(first);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).toContain('保存结果已确认');
});

it('resends the exact frozen request only after the original receipt is confirmed missing', async () => {
  onSave.mockRejectedValueOnce(new Error('response lost'));
  onCheckReceipt.mockResolvedValueOnce('not_found');
  await mount(); await click('编辑总览'); await fill('核对后原号重发'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  await click('核对原请求并重试');
  expect(onCheckReceipt.mock.calls[0][0]).toBe(first);
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave.mock.calls[1][0]).toBe(first);
  expect(onCheckReceipt.mock.invocationCallOrder[0]).toBeLessThan(onSave.mock.invocationCallOrder[1]);
  expect(host.querySelector('form')).toBeNull();
});

it('retains the frozen input through repeated receipt failures and keeps checking the same operation', async () => {
  onSave.mockRejectedValueOnce(new Error('response lost'));
  onCheckReceipt.mockRejectedValueOnce(new Error('receipt unavailable'))
    .mockRejectedValueOnce(new Error('receipt still unavailable'));
  await mount(); await click('编辑总览'); await fill('不能丢失的待核对稿'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await click('核对原请求并重试');
    expect(textarea().value).toBe('不能丢失的待核对稿');
    expect(textarea().disabled).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onCheckReceipt.mock.calls[attempt][0]).toBe(first);
    expect(host.textContent).toContain('暂未确认保存结果，输入已保留');
  }
  await click('核对原请求并重试');
  expect(onCheckReceipt.mock.calls[2][0]).toBe(first);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(host.querySelector('form')).toBeNull();
});

it('offers no write controls to a read-only viewer and rejects submission after permission is revoked', async () => {
  await mount({ canWrite: false });
  expect(host.textContent).toContain('已确认的原总览');
  expect(host.querySelector('button, form, textarea')).toBeNull();
  await mount({ canWrite: true }); await click('编辑总览'); await fill('撤权前输入');
  await mount({ canWrite: false });
  expect(textarea().value).toBe('撤权前输入');
  expect(textarea().disabled).toBe(true);
  expect(button('保存总览').disabled).toBe(true);
  await submit();
  expect(onSave).not.toHaveBeenCalled();
  expect(onCheckReceipt).not.toHaveBeenCalled();
});

it('ignores a save response that arrives after write permission is revoked', async () => {
  const pending = deferred<OverviewSaveResult>();
  onSave.mockReturnValueOnce(pending.promise);
  await mount(); await click('编辑总览'); await fill('不能被迟到响应清除的输入'); await click('保存总览');
  await mount({ canWrite: false });
  await act(async () => pending.resolve({ status: 'saved' }));
  expect(textarea().value).toBe('不能被迟到响应清除的输入');
  expect(host.textContent).toContain('当前账号已无法维护该客户');
  expect(host.textContent).not.toContain('保存结果已确认');
  expect(onSave).toHaveBeenCalledTimes(1);
});

it('keeps a pending save locked across permission loss and restoration, then recovers its original receipt', async () => {
  const pending = deferred<OverviewSaveResult>();
  onSave.mockReturnValueOnce(pending.promise);
  await mount(); await click('编辑总览'); await fill('权限变化期间保留的输入'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  await mount({ canWrite: false });
  expect(textarea().disabled).toBe(true);
  expect(button('取消').disabled).toBe(true);
  await mount({ canWrite: true });
  expect(textarea().value).toBe('权限变化期间保留的输入');
  expect(textarea().disabled).toBe(true);
  expect(button('取消').disabled).toBe(true);
  expect(button('正在核对保存…').disabled).toBe(true);
  await click('取消'); await submit(2);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onCheckReceipt).not.toHaveBeenCalled();
  await act(async () => pending.resolve({ status: 'saved' }));
  expect(textarea().value).toBe('权限变化期间保留的输入');
  expect(textarea().disabled).toBe(true);
  expect(host.textContent).toContain('维护资格已变化');
  expect(button('取消').disabled).toBe(true);
  await click('核对原请求并重试');
  expect(onCheckReceipt.mock.calls[0][0]).toBe(first);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(host.querySelector('form')).toBeNull();
});

it('does not resend after permission changes during a receipt lookup and requires a fresh lookup of the same request', async () => {
  const receipt = deferred<'saved' | 'not_found'>();
  onSave.mockRejectedValueOnce(new Error('response lost'));
  onCheckReceipt.mockReturnValueOnce(receipt.promise);
  await mount(); await click('编辑总览'); await fill('回执期间不能重发的输入'); await click('保存总览');
  const first = onSave.mock.calls[0][0];
  await click('核对原请求并重试');
  await mount({ canWrite: false }); await mount({ canWrite: true });
  expect(textarea().disabled).toBe(true);
  expect(button('取消').disabled).toBe(true);
  await submit();
  expect(onCheckReceipt).toHaveBeenCalledTimes(1);
  await act(async () => receipt.resolve('not_found'));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(textarea().value).toBe('回执期间不能重发的输入');
  expect(host.textContent).toContain('维护资格已变化');
  await click('核对原请求并重试');
  expect(onCheckReceipt).toHaveBeenCalledTimes(2);
  expect(onCheckReceipt.mock.calls[1][0]).toBe(first);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(host.querySelector('form')).toBeNull();
});

it.each(['account', 'customer', 'epoch'] as const)('does not apply a late save response after the %s changes', async change => {
  const pending = deferred<OverviewSaveResult>();
  onSave.mockReturnValueOnce(pending.promise);
  await mount(); await click('编辑总览'); await fill('旧会话输入'); await click('保存总览');
  await mount(switchSession(change));
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).not.toContain('旧会话输入');
  await click('编辑总览'); await fill('新会话尚未保存的输入');
  await act(async () => pending.resolve({ status: 'saved' }));
  expect(textarea().value).toBe('新会话尚未保存的输入');
  expect(button('保存总览').disabled).toBe(false);
  expect(host.textContent).not.toContain('保存结果已确认');
  expect(onSave).toHaveBeenCalledTimes(1);
});

it.each(['account', 'customer', 'epoch'] as const)('does not resend an old request after a late receipt response and a changed %s', async change => {
  const receipt = deferred<'saved' | 'not_found'>();
  onSave.mockRejectedValueOnce(new Error('response lost'));
  onCheckReceipt.mockReturnValueOnce(receipt.promise);
  await mount(); await click('编辑总览'); await fill('旧会话待查回执稿'); await click('保存总览');
  await click('核对原请求并重试');
  expect(onCheckReceipt).toHaveBeenCalledTimes(1);
  await mount(switchSession(change));
  await click('编辑总览'); await fill('新会话保留的输入');
  await act(async () => receipt.resolve('not_found'));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(textarea().value).toBe('新会话保留的输入');
  expect(textarea().disabled).toBe(false);
});

it('cancels without saving and reopens from the authoritative value', async () => {
  await mount(); await click('编辑总览'); await fill('主动放弃的输入'); await click('取消');
  expect(onSave).not.toHaveBeenCalled();
  expect(onCheckReceipt).not.toHaveBeenCalled();
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).toContain('已确认的原总览');
  expect(host.textContent).not.toContain('主动放弃的输入');
  await click('编辑总览');
  expect(textarea().value).toBe('已确认的原总览');
});
