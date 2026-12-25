// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContactPrivacyState as Privacy, SetContactPrivacyInput as Change } from '@contracts/customerContactPrivacy';
const api = vi.hoisted(() => ({
  actor: { id: 7 }, read: vi.fn(), write: vi.fn(), master: vi.fn(), module: vi.fn(), pending: vi.fn(), success: vi.fn(), options: vi.fn(), confirm: vi.fn(),
}));
const settingKey = (input: { groupId: number }) => [['customerGroup', 'getContactPrivacy'], { input, type: 'query' }] as const;
vi.mock('../src/hooks/useAuth', () => ({ useAuth: () => ({ user: api.actor }) }));
vi.mock('../src/components/common/AppNotifications', () => ({ useNotify: () => ({ success: api.success }) }));
vi.mock('../src/components/common/AppConfirm', () => ({ useConfirm: () => api.confirm }));
vi.mock('@trpc/react-query', () => ({ getQueryKey: (_procedure: unknown, input?: { groupId: number }, type = 'any') => input
  ? [['customerGroup', 'getContactPrivacy'], { input, ...(type !== 'any' ? { type } : {}) }] : [['customerGroup', 'getContactPrivacy']] }));
vi.mock('../src/providers/trpc', async () => {
  const { useQuery, useMutation, useQueryClient } = await import('@tanstack/react-query');
  const key = (input: { groupId: number }) => [['customerGroup', 'getContactPrivacy'], { input, type: 'query' }] as const;
  return { trpc: {
    useUtils: () => {
      const client = useQueryClient();
      return { customerGroup: { getContactPrivacy: {
        setData: (input: { groupId: number }, data: Privacy) => client.setQueryData(key(input), data),
      } } };
    },
    customerGroup: {
      getContactPrivacy: { useQuery: (input: { groupId: number }, options: object) => {
        api.options(options);
        return useQuery({ queryKey: key(input), queryFn: () => api.read(input) as Promise<Privacy>, ...options });
      } },
      setContactPrivacy: { useMutation: () => useMutation({ mutationFn: (input: Change) => api.write(input) as Promise<Privacy> }) },
    },
  } };
});

import ContactPrivacySettings from '../src/features/customer/ContactPrivacySettings';

let host: HTMLDivElement, root: Root, client: QueryClient;
const initial: Privacy = { anonymous: false, version: 3, ownerUserId: 7, canManage: true };
const masterKey = [['customerGroup', 'getMaster'], { input: { groupId: 1 } }] as const;
function CustomerWithCachedMaster() {
  const master = useQuery({ queryKey: masterKey, queryFn: () => api.master() as Promise<{
    speaker: string; contactPrivacy?: Pick<Privacy, 'anonymous' | 'version'>;
  }>, staleTime: 30_000 });
  return <><p data-testid="contact-name">{master.data?.speaker ?? '正在读取客户资料'}</p>
    {master.data && <><input aria-label="未提交的主档选择" defaultValue="未改动" /><ContactPrivacySettings groupId={1} /></>}</>;
}
function InitialModuleQueries() {
  const failed = useQuery({ queryKey: [['pocScenario', 'listByCustomer']], queryFn: () => api.module() as Promise<string>, retry: false });
  const pending = useQuery({ queryKey: [['painPoint', 'listByCustomer']], queryFn: () => api.pending() as Promise<string>, retry: false });
  return <><p>{failed.error?.message}</p><p>{pending.data ?? '模块正在首次加载'}</p></>;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
async function mount(groupId = 1) {
  await act(async () => root.render(<QueryClientProvider client={client}><ContactPrivacySettings groupId={groupId} /></QueryClientProvider>));
  await flush();
}
async function mountCustomer(withModules = false) {
  await act(async () => root.render(<QueryClientProvider client={client}><CustomerWithCachedMaster />
    {withModules && <InitialModuleQueries />}</QueryClientProvider>));
  await flush();
}
async function ready() {
  await vi.waitFor(async () => { await flush(); expect(host.querySelector('input')).not.toBeNull(); });
}
function button(text: string) {
  const result = Array.from(host.querySelectorAll('button')).find(element => element.textContent === text);
  if (!result) throw Error(`Missing button: ${text}`);
  return result;
}
async function click(text: string) {
  await act(async () => button(text).click());
  await flush();
}
async function toggle() {
  await act(async () => host.querySelector<HTMLInputElement>('input')!.click());
  await flush();
}
beforeEach(() => {
  vi.clearAllMocks();
  api.actor = { id: 7 };
  api.read.mockReset().mockResolvedValue(initial);
  api.write.mockReset().mockResolvedValue({ ...initial, anonymous: true, version: 4 });
  api.master.mockReset().mockResolvedValue({ speaker: '陈明远' });
  api.module.mockReset(); api.pending.mockReset();
  api.confirm.mockReset().mockResolvedValue(true);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  host = document.createElement('div'); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear(); host.remove(); vi.restoreAllMocks();
});

it('loads the actual state, saves explicitly with a version and operation ID, and drops cached full names', async () => {
  const reset = vi.spyOn(client, 'resetQueries');
  const oldContentKey = [['customerGroup', 'getMaster'], { input: { groupId: 1 } }];
  client.setQueryData(oldContentKey, { contacts: [{ name: '赵明远' }] });
  await mount(); await ready();
  client.setQueryData(oldContentKey, { contacts: [{ name: '赵明远' }] });
  const resetsBeforeSaving = reset.mock.calls.length;
  const checkbox = host.querySelector<HTMLInputElement>('input')!;
  expect(checkbox.checked).toBe(false);
  expect(checkbox.closest('label')?.textContent).toContain('联系人姓名匿名');
  expect(host.textContent).toContain('关闭后显示已保存的姓名');
  expect(host.textContent).toContain('历史姓名若已打码，需补全后才能显示全名。');
  expect(api.options).toHaveBeenLastCalledWith({ retry: false, staleTime: 0 });
  expect(button('保存姓名设置').disabled).toBe(true);
  await toggle();
  expect(api.write).not.toHaveBeenCalled();
  await click('保存姓名设置');
  await vi.waitFor(() => expect(api.success).toHaveBeenCalledTimes(1));
  expect(api.write).toHaveBeenCalledWith({
    groupId: 1, anonymous: true, expectedVersion: 3, expectedOwnerUserId: 7,
    operationId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
  });
  expect(client.getQueryData(oldContentKey)).toBeUndefined();
  expect(client.getQueryData(settingKey({ groupId: 1 }))).toMatchObject({ anonymous: true, version: 4 });
  expect(checkbox.checked).toBe(true);
  expect(button('保存姓名设置').disabled).toBe(true);
  expect(reset.mock.calls.length).toBe(resetsBeforeSaving + 1);
  expect(api.confirm).toHaveBeenCalledTimes(1);
});

it('warns before a local setting change and leaves the current business draft and cache intact when canceled', async () => {
  client.setQueryData(masterKey, { id: 1, speaker: '陈明远', contactPrivacy: { anonymous: false, version: 3 } });
  await mountCustomer();
  await vi.waitFor(async () => { await flush(); expect(host.querySelector('form')).not.toBeNull(); });
  const draft = host.querySelector<HTMLInputElement>('input[aria-label="未提交的主档选择"]')!;
  draft.value = '尚未保存的POC与痛点内容';
  const before = client.getQueryData(masterKey);
  const reset = vi.spyOn(client, 'resetQueries');
  api.confirm.mockResolvedValueOnce(false);
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click('保存姓名设置');
  expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({
    description: '切换会刷新当前客户页，未保存的业务编辑将丢失。请先保存或取消其他编辑。',
    cancelLabel: '返回处理编辑', confirmLabel: '放弃未保存编辑并切换', tone: 'danger', signal: expect.any(AbortSignal),
  }));
  expect(api.write).not.toHaveBeenCalled();
  expect(reset).not.toHaveBeenCalled();
  expect(client.getQueryData(masterKey)).toBe(before);
  expect(draft.isConnected).toBe(true);
  expect(draft.value).toBe('尚未保存的POC与痛点内容');
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  expect(button('保存姓名设置').disabled).toBe(false);
});

it.each(['unmount', 'customer', 'account', 'owner', 'policy'])(
  'aborts a pending confirmation after the %s changes and ignores its late approval', async change => {
    const pending = deferred<boolean>();
    api.confirm.mockReturnValueOnce(pending.promise);
    await mount(); await ready(); await toggle(); await click('保存姓名设置');
    const signal = api.confirm.mock.calls[0][0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(api.write).not.toHaveBeenCalled();
    if (change === 'unmount') await act(async () => root.render(null));
    else if (change === 'customer') await mount(2);
    else if (change === 'account') { api.actor = { id: 8 }; await mount(); }
    else await act(async () => client.setQueryData(settingKey({ groupId: 1 }), change === 'owner'
      ? { ...initial, ownerUserId: 8, canManage: false }
      : { ...initial, anonymous: true, version: 4 }));
    await flush();
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(true));
    await flush();
    expect(api.write).not.toHaveBeenCalled();
    expect(api.success).not.toHaveBeenCalled();
  },
);

it('shows the server state without offering controls to a read-only viewer', async () => {
  api.read.mockResolvedValue({ ...initial, anonymous: true, canManage: false });
  await mount();
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('联系人姓名：匿名显示'); });
  expect(host.querySelector('input,form')).toBeNull();
  expect(api.write).not.toHaveBeenCalled();
});

it('clears a fresh full-name cache on the first privacy observation without resetting unrelated queries or looping on remount', async () => {
  const privacy = { ...initial, anonymous: true, canManage: false };
  api.read.mockResolvedValue(privacy);
  api.master.mockResolvedValue({ speaker: '陈**' });
  const authKey = [['auth', 'me']];
  const candidateKey = [['candidate', 'list'], { input: { customerGroupId: 1 } }];
  client.setQueryData(settingKey({ groupId: 1 }), privacy);
  client.setQueryData(masterKey, { speaker: '陈明远' });
  client.setQueryData(candidateKey, { speaker: '陈明远' });
  client.setQueryData(authKey, { username: 'current-reader' });
  await mountCustomer();
  await vi.waitFor(async () => { await flush(); expect(host.querySelector('[data-testid="contact-name"]')?.textContent).toBe('陈**'); });
  expect(host.textContent).toContain('联系人姓名：匿名显示');
  expect(client.getQueryData(candidateKey)).toBeUndefined();
  expect(client.getQueryData(authKey)).toEqual({ username: 'current-reader' });
  expect(api.master).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<QueryClientProvider client={client}>{null}</QueryClientProvider>));
  await mountCustomer(); await flush();
  expect(api.master).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('陈明远');
});

it('keeps a matching stamped master mounted when only owner or management permissions change', async () => {
  client.setQueryData(masterKey, { speaker: '陈明远', contactPrivacy: { anonymous: false, version: 3 } });
  await mountCustomer();
  await vi.waitFor(async () => { await flush(); expect(host.querySelector('form')).not.toBeNull(); });
  const selection = host.querySelector<HTMLInputElement>('input[aria-label="未提交的主档选择"]')!;
  selection.value = '尚未提交的移交选择';
  expect(api.master).not.toHaveBeenCalled();
  await act(async () => client.setQueryData(settingKey({ groupId: 1 }), { ...initial, ownerUserId: 8, canManage: false }));
  await flush();
  expect(api.master).not.toHaveBeenCalled();
  expect(selection.isConnected).toBe(true);
  expect(selection.value).toBe('尚未提交的移交选择');
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).toContain('联系人姓名：完整显示');
});

it('retains internal owner-transfer member options while removing cached customer contact content', async () => {
  const usersKey = [['actionItem', 'listAssignableUsers']];
  const contactsKey = [['stakeholder', 'listByCustomer'], { input: { customerId: 1 } }];
  const members = [{ id: 7, username: 'fixture-owner' }, { id: 8, username: 'fixture-member' }];
  client.setQueryData(masterKey, { id: 1, speaker: '陈**', contactPrivacy: { anonymous: true, version: 4 } });
  client.setQueryData(usersKey, members);
  client.setQueryData(contactsKey, [{ speaker: '陈明远' }]);
  api.read.mockResolvedValue({ ...initial, anonymous: true, version: 4 });
  await mount(); await ready();
  expect(client.getQueryData(usersKey)).toBe(members);
  expect(client.getQueryData(contactsKey)).toBeUndefined();
  expect(client.getQueryData(masterKey)).toMatchObject({ contactPrivacy: { anonymous: true, version: 4 } });
});

it('does not automatically retry failed modules or restart initial pending requests on its first policy read', async () => {
  const policy = deferred<Privacy>(), pending = deferred<string>();
  api.read.mockReturnValueOnce(policy.promise);
  api.module.mockRejectedValueOnce(Error('客户业务资料读取失败503')).mockResolvedValue('不应自动重发');
  api.pending.mockReturnValueOnce(pending.promise).mockResolvedValue('不应重新加载');
  client.setQueryData(masterKey, { speaker: '陈明远', contactPrivacy: { anonymous: false, version: 3 } });
  await mountCustomer(true);
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('客户业务资料读取失败503'); });
  await act(async () => policy.resolve(initial));
  await flush();
  expect(host.textContent).toContain('客户业务资料读取失败503');
  expect(host.textContent).toContain('模块正在首次加载');
  expect(api.master).not.toHaveBeenCalled();
  expect(api.module).toHaveBeenCalledTimes(1);
  expect(api.pending).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve('原首次请求完成'));
  await flush();
  expect(host.textContent).toContain('原首次请求完成');
  expect(host.textContent).toContain('客户业务资料读取失败503');
  expect(api.module).toHaveBeenCalledTimes(1);
});

it.each(['older policy', 'missing stamp', 'another customer stamp'])(
  'cancels a first pending full-name response when this customer has %s, while preserving module errors', async state => {
    const privacy = { ...initial, anonymous: true, version: 4, canManage: false };
    const policy = deferred<Privacy>(), late = deferred<string>();
    api.read.mockReturnValueOnce(policy.promise).mockResolvedValue(privacy);
    api.master.mockResolvedValue({ id: 1, speaker: '陈**', contactPrivacy: { anonymous: true, version: 4 } });
    api.module.mockRejectedValueOnce(Error('客户业务资料读取失败503')).mockResolvedValue('不应自动重发');
    api.pending.mockReturnValueOnce(late.promise).mockResolvedValue('陈**负责资料核对');
    client.setQueryData(masterKey, { id: 1, speaker: '陈明远',
      ...(state === 'older policy' ? { contactPrivacy: { anonymous: false, version: 3 } } : {}),
    });
    if (state === 'another customer stamp') {
      client.setQueryData([['customerGroup', 'getMaster'], { input: { groupId: 2 } }], {
        id: 2, speaker: '其他客户的陈**', contactPrivacy: { anonymous: true, version: 4 },
      });
    }
    await mountCustomer(true);
    await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('客户业务资料读取失败503'); });
    expect(api.pending).toHaveBeenCalledTimes(1);
    await act(async () => policy.resolve(privacy));
    await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('陈**负责资料核对'); });
    expect(api.pending).toHaveBeenCalledTimes(2);
    await act(async () => late.resolve('陈明远负责资料核对'));
    await flush();
    expect(host.textContent).toContain('联系人姓名：匿名显示');
    expect(host.textContent).toContain('客户业务资料读取失败503');
    expect(host.textContent).not.toContain('陈明远');
    expect(client.getQueryData([['painPoint', 'listByCustomer']])).toBe('陈**负责资料核对');
    expect(api.module).toHaveBeenCalledTimes(1);
  },
);

it('refreshes a read-only viewer after a remote policy change and ignores an older full-name response', async () => {
  api.read.mockResolvedValue({ ...initial, canManage: false });
  client.setQueryData(masterKey, { speaker: '陈明远' });
  await mountCustomer();
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('联系人姓名：完整显示'); });
  expect(api.master).toHaveBeenCalledTimes(1);
  const late = deferred<{ speaker: string }>();
  api.master.mockReturnValueOnce(late.promise).mockResolvedValue({ speaker: '陈**' });
  let oldRequest!: Promise<void>;
  await act(async () => { oldRequest = client.refetchQueries({ queryKey: masterKey }); });
  await vi.waitFor(() => expect(api.master).toHaveBeenCalledTimes(2));
  api.read.mockResolvedValue({ ...initial, anonymous: true, version: 4, canManage: false });
  await act(async () => client.refetchQueries({ queryKey: settingKey({ groupId: 1 }) }));
  await vi.waitFor(async () => { await flush(); expect(host.querySelector('[data-testid="contact-name"]')?.textContent).toBe('陈**'); });
  await act(async () => { late.resolve({ speaker: '陈明远' }); await oldRequest; });
  await flush();
  expect(host.textContent).toContain('联系人姓名：匿名显示');
  expect(host.textContent).not.toContain('陈明远');
  expect(client.getQueryData(masterKey)).toEqual({ speaker: '陈**' });
  expect(api.master).toHaveBeenCalledTimes(3);
  expect(api.write).not.toHaveBeenCalled();
  expect(api.success).not.toHaveBeenCalled();
});

it('does not represent loading or a failed query as a disabled anonymity setting', async () => {
  const waiting = deferred<Privacy>();
  api.read.mockReturnValueOnce(waiting.promise);
  await mount();
  expect(host.textContent).toContain('正在读取联系人姓名设置');
  expect(host.querySelector('input')).toBeNull();
  api.read.mockRejectedValueOnce(Error('读取中断'));
  await act(async () => waiting.resolve(initial));
  await ready();
  await act(async () => client.resetQueries());
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('读取中断'); });
  expect(host.querySelector('input')).toBeNull();
  api.read.mockResolvedValue(initial);
  await click('重新读取姓名设置'); await ready();
});

it('keeps the choice after a rejected save and reuses the operation ID only after reading current state', async () => {
  api.write.mockRejectedValueOnce(Error('连接中断'));
  await mount(); await ready(); await toggle();
  await click('保存姓名设置');
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('连接中断'); });
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(true);
  expect(api.success).not.toHaveBeenCalled();
  const first = api.write.mock.calls[0][0];
  const readsAfterFailure = api.read.mock.calls.length;
  await click('核对并重试保存');
  await vi.waitFor(() => expect(api.write).toHaveBeenCalledTimes(2));
  expect(api.read.mock.calls.length).toBeGreaterThan(readsAfterFailure);
  expect(api.write.mock.calls[1][0]).toEqual(first);
});

it('recognizes a committed result after losing its response without writing again', async () => {
  const saved = { ...initial, anonymous: true, version: 4 };
  api.write.mockImplementationOnce(async () => {
    api.read.mockResolvedValue(saved);
    throw Error('响应丢失');
  });
  await mount(); await ready(); await toggle(); await click('保存姓名设置');
  await vi.waitFor(() => expect(api.success).toHaveBeenCalledWith('已核对联系人姓名设置', expect.any(String)));
  expect(api.write).toHaveBeenCalledTimes(1);
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it.each([true, false])('does not replace a newer policy with a late mutation result whose anonymous value is %s', async anonymous => {
  const waiting = deferred<Privacy>();
  api.write.mockReturnValueOnce(waiting.promise);
  client.setQueryData(masterKey, { id: 1, speaker: '陈明远', contactPrivacy: { anonymous: false, version: 3 } });
  await mountCustomer();
  await vi.waitFor(async () => { await flush(); expect(host.querySelector('form')).not.toBeNull(); });
  const draft = host.querySelector<HTMLInputElement>('input[aria-label="未提交的主档选择"]')!;
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click('保存姓名设置');
  expect(api.write).toHaveBeenCalledTimes(1);
  const newer = { ...initial, anonymous: true, version: 5 };
  await act(async () => {
    client.setQueryData(masterKey, { id: 1, speaker: '陈**', contactPrivacy: { anonymous: true, version: 5 } });
    client.setQueryData(settingKey({ groupId: 1 }), newer);
  });
  await flush();
  expect(draft.isConnected).toBe(true);
  const reset = vi.spyOn(client, 'resetQueries');
  await act(async () => waiting.resolve({ ...initial, anonymous, version: 4 }));
  await flush();
  expect(client.getQueryData(settingKey({ groupId: 1 }))).toEqual(newer);
  expect(client.getQueryData(masterKey)).toMatchObject({ speaker: '陈**', contactPrivacy: { anonymous: true, version: 5 } });
  expect(draft.isConnected).toBe(true);
  expect(reset).not.toHaveBeenCalled();
  expect(api.success).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('该操作已有结果');
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
});

it('keeps a changed choice actionable when both saving and the recovery read are unconfirmed', async () => {
  await mount(); await ready(); await toggle();
  api.write.mockRejectedValueOnce(Error('保存响应丢失'));
  api.read.mockRejectedValue(Error('无法核对最新状态'));
  await click('保存姓名设置');
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('无法核对最新状态'); });
  const firstId = api.write.mock.calls[0][0].operationId;
  await toggle();
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
  expect(button('核对并重试保存').disabled).toBe(false);
  api.read.mockResolvedValue(initial);
  api.write.mockResolvedValue(initial);
  await click('核对并重试保存');
  await vi.waitFor(() => expect(api.write).toHaveBeenCalledTimes(2));
  expect(api.write.mock.calls[1][0]).toMatchObject({ anonymous: false, expectedVersion: 3 });
  expect(api.write.mock.calls[1][0].operationId).not.toBe(firstId);
});

it('preserves a conflicted choice and requires explicit review before using a newer version', async () => {
  api.write.mockImplementationOnce(async () => {
    api.read.mockResolvedValue({ ...initial, version: 5 });
    throw Error('版本冲突');
  });
  await mount(); await ready(); await toggle(); await click('保存姓名设置');
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('版本冲突'); });
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(true);
  expect(button('核对并重试保存').disabled).toBe(true);
  const originalId = api.write.mock.calls[0][0].operationId;
  await click('按最新设置重新核对');
  expect(api.write).toHaveBeenCalledTimes(1);
  api.write.mockResolvedValue({ ...initial, anonymous: true, version: 6 });
  await click('核对并重试保存');
  await vi.waitFor(() => expect(api.write).toHaveBeenCalledTimes(2));
  expect(api.write.mock.calls[1][0]).toMatchObject({ anonymous: true, expectedVersion: 5 });
  expect(api.write.mock.calls[1][0].operationId).not.toBe(originalId);
});

it('never silently adopts a refreshed version while an unsaved selection is being edited', async () => {
  await mount(); await ready(); await toggle();
  await act(async () => client.setQueryData(settingKey({ groupId: 1 }), { ...initial, version: 9 }));
  await flush();
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(true);
  expect(button('保存姓名设置').disabled).toBe(true);
  expect(host.textContent).toContain('你的选择尚未保存');
  expect(api.write).not.toHaveBeenCalled();
});

it('does not carry an unsaved setting to another customer or account', async () => {
  await mount(); await ready(); await toggle();
  api.read.mockResolvedValue({ ...initial, anonymous: true });
  await mount(2); await ready();
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(true);
  expect(button('保存姓名设置').disabled).toBe(true);
  await toggle();
  api.actor = { id: 8 };
  api.read.mockResolvedValue({ ...initial, anonymous: true, canManage: false });
  await act(async () => client.resetQueries());
  await mount(2);
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('由主档负责人设置'); });
  expect(host.querySelector('input')).toBeNull();
  expect(api.write).not.toHaveBeenCalled();
});

it('ignores a late save response after switching to another customer', async () => {
  const waiting = deferred<Privacy>();
  api.write.mockReturnValueOnce(waiting.promise);
  await mount(); await ready(); await toggle(); await click('保存姓名设置');
  await mount(2); await ready();
  const otherContentKey = [['customerGroup', 'getMaster'], { input: { groupId: 2 } }];
  client.setQueryData(otherContentKey, { summary: '另一个客户的当前资料' });
  await act(async () => waiting.resolve({ ...initial, anonymous: true, version: 4 }));
  await flush();
  expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
  expect(client.getQueryData(otherContentKey)).toEqual({ summary: '另一个客户的当前资料' });
  expect(api.success).not.toHaveBeenCalled();
});
