// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchivedDraft } from '../src/features/knowledge-pack/draftArchive';
import type { RecordingDraft } from '../src/features/knowledge-pack/recordingDraft';

const api = vi.hoisted(() => ({
  master: vi.fn(async ({ groupId }: { groupId: number }): Promise<{ id: number; canWrite: boolean } | null> => ({ id: groupId, canWrite: true })),
  directory: vi.fn(async (): Promise<{ id: number; name: string; industry: string | null }[]> => []),
  confirm: vi.fn(async (_options: unknown) => true),
  archive: vi.fn(async (userId: number, state: RecordingDraft): Promise<ArchivedDraft> => ({ id: 'protected', userId, savedAt: 1, state })),
  list: vi.fn(async (_userId: number): Promise<ArchivedDraft[]> => []),
  read: vi.fn(async (_userId: number, _id: string): Promise<ArchivedDraft | null> => null),
  readFile: vi.fn(async (_userId: number, _id: string): Promise<File | null> => null),
  storeFile: vi.fn(async (_userId: number, _file: File, id?: string) => id ?? 'stored-file'),
  replace: vi.fn((_draft: RecordingDraft) => {}),
  busy: vi.fn((_busy: boolean) => {}),
}));
vi.mock('../src/providers/trpc', () => {
  const utils = { client: { customerGroup: {
    getMaster: { query: api.master }, directory: { query: api.directory },
  } } };
  return { trpc: { useUtils: () => utils } };
});
vi.mock('../src/components/common/AppConfirm', async importOriginal => ({
  ...await importOriginal<typeof import('../src/components/common/AppConfirm')>(),
  useConfirm: () => api.confirm,
}));
vi.mock('../src/features/knowledge-pack/draftArchive', () => ({
  archiveDraft: api.archive, listArchivedDrafts: api.list, readArchivedDraft: api.read,
  readDraftFile: api.readFile, storeDraftFile: api.storeFile,
  commitDraftFiles: async (userId: number, state: RecordingDraft, accept: (state: RecordingDraft) => boolean) => {
    const persist = async (file: File, id?: string | null) => id && await api.readFile(userId, id)
      ? id : api.storeFile(userId, file, id ?? undefined);
    const next = { ...state,
      audioStorageId: state.file ? await persist(state.file, state.audioStorageId) : state.audioStorageId,
      textFiles: await Promise.all(state.textFiles.map(async entry => ({ ...entry,
        fileStorageId: entry.originalFile ? await persist(entry.originalFile, entry.fileStorageId) : entry.fileStorageId,
      }))),
    };
    return accept(next) ? next : null;
  },
  hydrateDraft: async (userId: number, state: RecordingDraft) => {
    const file = state.file ?? (state.audioStorageId ? await api.readFile(userId, state.audioStorageId) : null);
    if (state.audioStorageId && !file) throw Error('草稿音频暂时无法读取');
    const textFiles = await Promise.all(state.textFiles.map(async entry => {
      const originalFile = entry.originalFile ?? (entry.fileStorageId ? await api.readFile(userId, entry.fileStorageId) : undefined);
      if (entry.fileStorageId && !originalFile) throw Error('草稿原文件暂时无法读取');
      return { ...entry, originalFile: originalFile ?? undefined };
    }));
    return { ...state, file, textFiles };
  },
}));

import { RecordingDraftTransitions } from '../src/features/knowledge-pack/RecordingDraftTransitions';
import { newVisitPath, parseNewVisitContext } from '../src/features/knowledge-pack/newVisitContext';
import { parseMaterialContext } from '../src/components/knowledge-pack/materialContext';
import { initialState, LEGACY_DRAFT_KEY, loadSavedState, saveState } from '../src/features/knowledge-pack/recordingDraft';
import { AppProviders } from './support/AppProviders';

const source = '/customers/profile?groupId=2&view=visits&visit=historical';
const groups = [
  { id: 1, name: '客户甲当前名称', industry: '制造业' },
  { id: 2, name: '客户乙当前名称', industry: '教育' },
];
function draft(overrides: Partial<RecordingDraft> = {}): RecordingDraft {
  return { ...initialState, ...overrides };
}
function archived(state: RecordingDraft): ArchivedDraft {
  return { id: 'archive-b', userId: 7, savedAt: 1, state };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function Subject({ initial, blocked }: { initial: RecordingDraft; blocked: boolean }) {
  const [current, setCurrent] = useState(initial);
  const location = useLocation();
  const parsed = parseNewVisitContext(location.search);
  return <>
    <RecordingDraftTransitions userId={7} state={current} context={parsed === 'invalid' ? null : parsed}
      contextKey={location.key} blocked={blocked} onBusy={api.busy} onReplace={next => {
        api.replace(next);
        setCurrent(next);
      }} />
    <output aria-label="当前草稿客户">{current.customerName}</output>
    <output aria-label="当前草稿行业">{current.customerIndustry}</output>
    <textarea aria-label="当前草稿正文" readOnly value={current.textInput} />
  </>;
}

let host: HTMLDivElement;
let root: Root;
let unmounted: boolean;
async function mount(initial = draft(), route = '/process-recording', blocked = false) {
  await act(async () => root.render(<MemoryRouter initialEntries={[route]}>
    <AppProviders><Subject initial={initial} blocked={blocked} /></AppProviders>
  </MemoryRouter>));
}
function button(text: string) {
  const found = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === text);
  if (!found) throw Error(`Missing button ${text}`);
  return found;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
function currentText() {
  return (host.querySelector('[aria-label="当前草稿正文"]') as HTMLTextAreaElement).value;
}
function currentCustomer() {
  return host.querySelector('[aria-label="当前草稿客户"]')?.textContent;
}
async function showArchived(state: RecordingDraft) {
  const entry = archived(state);
  api.list.mockResolvedValue([entry]);
  api.read.mockResolvedValue(entry);
  await click('已归档草稿');
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  api.master.mockImplementation(async ({ groupId }) => ({ id: groupId, canWrite: true }));
  api.directory.mockResolvedValue(groups);
  api.confirm.mockResolvedValue(true);
  api.archive.mockImplementation(async (userId, state) => ({ id: 'protected', userId, savedAt: 1, state }));
  api.list.mockResolvedValue([]);
  api.read.mockResolvedValue(null);
  api.readFile.mockResolvedValue(null);
  api.storeFile.mockImplementation(async (_userId, _file, id) => id ?? 'stored-file');
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  unmounted = false;
});
afterEach(async () => {
  if (!unmounted) await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('new visit context parsing', () => {
  it('roundtrips a stable positive ID and the full customer source path', () => {
    const path = newVisitPath(2, source);
    const search = path.slice(path.indexOf('?'));
    expect(parseNewVisitContext(search)).toEqual({ customerGroupId: 2, returnTo: source });
    expect(parseMaterialContext(search)).toBeNull();
    expect(parseNewVisitContext('?newVisitCustomerGroupId=9007199254740991')).toEqual({
      customerGroupId: Number.MAX_SAFE_INTEGER, returnTo: null,
    });
    expect(parseNewVisitContext('?unrelated=value')).toBeNull();
  });

  it.each([
    '?newVisitCustomerGroupId=', '?newVisitCustomerGroupId=0', '?newVisitCustomerGroupId=-1',
    '?newVisitCustomerGroupId=2.5', '?newVisitCustomerGroupId=1e3',
    '?newVisitCustomerGroupId=9007199254740992',
    '?newVisitCustomerGroupId=1&newVisitCustomerGroupId=2',
    '?newVisitCustomerGroupId=1&returnTo=a&returnTo=b',
  ])('rejects ambiguous or invalid identity %s', search => {
    expect(parseNewVisitContext(search)).toBe('invalid');
  });

  it('keeps existing material parsing independent and exposes mixed references for host rejection', () => {
    const existing = '?customerGroupId=1&visitId=2&batchId=3&materialVersion=4&taskId=5&resultId=6';
    expect(parseNewVisitContext(existing)).toBeNull();
    expect(parseMaterialContext(existing)).toMatchObject({
      kind: 'review', ref: { customerGroupId: 1, visitId: 2, batchId: 3, version: 4 }, taskId: 5, resultId: 6,
    });
    expect(parseNewVisitContext('?customerGroupId=1')).toBeNull();
    expect(parseMaterialContext('?customerGroupId=1')).toBe('invalid');
    const mixed = `${existing}&newVisitCustomerGroupId=1`;
    expect(parseNewVisitContext(mixed)).toEqual({ customerGroupId: 1, returnTo: null });
    expect(parseMaterialContext(mixed)).toMatchObject({ kind: 'review' });
  });
});

describe('customer context draft transitions', () => {
  it('prefills a blank detail entry from the current authorized directory', async () => {
    await mount(draft(), newVisitPath(2, source));
    expect(api.master).toHaveBeenCalledWith({ groupId: 2 });
    expect(api.directory).toHaveBeenCalledOnce();
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.archive).not.toHaveBeenCalled();
    expect(api.replace).toHaveBeenCalledOnce();
    expect(loadSavedState(7)).toMatchObject({
      customerGroupId: 2, customerName: groups[1].name, customerIndustry: '教育', returnTo: source, textInput: '',
    });
    expect(currentCustomer()).toBe(groups[1].name);
  });

  it('keeps the same customer draft material and edited industry while refreshing its name', async () => {
    const current = draft({
      customerGroupId: 2, customerName: '客户乙旧名称', customerIndustry: '手改行业', textInput: '已填原文',
      visitPurpose: '本次目的', materialSubmissionId: 'existing-request', parsedJson: { reviewed: true },
    });
    await mount(current, newVisitPath(2, source));
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.archive).not.toHaveBeenCalled();
    expect(api.replace).toHaveBeenCalledWith(expect.objectContaining({
      customerGroupId: 2, customerName: groups[1].name, customerIndustry: '手改行业', textInput: '已填原文',
      visitPurpose: '本次目的', materialSubmissionId: 'existing-request', parsedJson: { reviewed: true }, returnTo: source,
    }));
  });

  it('revalidates the handled current customer after refresh while preserving edited fields', async () => {
    const current = draft({
      customerGroupId: 1, customerName: '已决定继续的客户甲', textInput: '保留已填写正文',
      customerIndustry: '手改行业', handledContextKey: 'default',
    });
    await mount(current, newVisitPath(2, source));
    expect(api.master).toHaveBeenCalledWith({ groupId: 1 });
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentCustomer()).toBe('已决定继续的客户甲');
    expect(currentText()).toBe('保留已填写正文');
    expect(host.querySelector('[aria-label="当前草稿行业"]')?.textContent).toBe('手改行业');
  });

  it('restores the original audio when cancelling a switch to another customer', async () => {
    const file = new File(['original-audio'], '原客户音频.wav', { type: 'audio/wav' });
    const current = draft({
      customerGroupId: 1, customerName: '客户甲', audioStorageId: 'saved-audio',
      audioFileInfo: { name: file.name, size: file.size, lastModified: file.lastModified },
    });
    api.readFile.mockResolvedValue(file);
    api.confirm.mockResolvedValue(false);
    await mount(current, newVisitPath(2, source));
    expect(api.archive).not.toHaveBeenCalled();
    expect(api.replace).toHaveBeenCalledWith(expect.objectContaining({
      customerGroupId: 1, customerName: '客户甲', file, audioStorageId: 'saved-audio',
    }));
    expect(api.storeFile).not.toHaveBeenCalled();
    expect(loadSavedState(7)).toMatchObject({ customerGroupId: 1, audioStorageId: 'saved-audio', audioFileInfo: { name: file.name } });
    expect(currentCustomer()).toBe('客户甲');
  });

  it('reports revoked access on a handled context without discarding its draft', async () => {
    api.master.mockRejectedValueOnce(Error('客户权限已撤回'));
    await mount(draft({ customerGroupId: 1, textInput: '保留撤权前正文', handledContextKey: 'default' }), newVisitPath(2, source));
    expect(api.master).toHaveBeenCalledWith({ groupId: 1 });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('客户权限已撤回');
    expect(api.replace).not.toHaveBeenCalled();
    expect(api.archive).not.toHaveBeenCalled();
    expect(currentText()).toBe('保留撤权前正文');
  });

  it('continues the original customer draft when switching is cancelled', async () => {
    api.confirm.mockResolvedValue(false);
    const current = draft({ customerGroupId: 1, customerName: '客户甲', textInput: '甲的原文', returnTo: '/customers/profile?groupId=1' });
    await mount(current, newVisitPath(2, source));
    expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '切换拜访草稿？', confirmLabel: '归档并切换', cancelLabel: '继续原草稿',
    }));
    expect(api.archive).not.toHaveBeenCalled();
    expect(currentCustomer()).toBe('客户甲');
    expect(currentText()).toBe('甲的原文');
    expect(loadSavedState(7)).toMatchObject({ customerGroupId: 1, textInput: '甲的原文', returnTo: '/customers/profile?groupId=1', handledContextKey: 'default' });
  });

  it('waits for the complete current draft archive before replacing it with a blank target draft', async () => {
    const protection = deferred<ArchivedDraft>();
    api.archive.mockReturnValueOnce(protection.promise);
    const current = draft({
      customerGroupId: 1, customerName: '客户甲', mode: 'text', textInput: '甲原文', rawResponse: '甲结果',
      parsedJson: { reviewed: true }, materialSubmissionId: 'old-submission', participants: '甲参会人',
    });
    await mount(current, newVisitPath(2, source));
    expect(api.archive).toHaveBeenCalledWith(7, expect.objectContaining(current));
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentCustomer()).toBe('客户甲');
    await act(async () => protection.resolve(archived(current)));
    expect(api.replace).toHaveBeenCalledOnce();
    expect(api.replace).toHaveBeenCalledWith(expect.objectContaining({
      customerGroupId: 2, customerName: groups[1].name, customerIndustry: '教育', textInput: '', rawResponse: '',
      parsedJson: null, materialSubmissionId: null, participants: '', textFiles: [], file: null, returnTo: source,
    }));
    expect(api.archive.mock.invocationCallOrder[0]).toBeLessThan(api.replace.mock.invocationCallOrder[0]);
  });

  it('keeps the current draft when archiving fails', async () => {
    const current = draft({ customerGroupId: 1, customerName: '客户甲', textInput: '不能丢的材料' });
    saveState(7, current);
    api.archive.mockRejectedValueOnce(Error('归档空间不足'));
    await mount(current, newVisitPath(2, source));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('归档空间不足');
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentText()).toBe('不能丢的材料');
    expect(loadSavedState(7)?.customerGroupId).toBe(1);
  });

  it('locks continue-current while its file commit is pending and replaces the draft once after success', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify(draft({ textInput: '旧版正文' })));
    const file = new File(['current-audio'], '当前原件.wav', { type: 'audio/wav' });
    const current = draft({ customerGroupId: 1, customerName: '保留客户甲', textInput: '保留现稿正文', file });
    api.master.mockRejectedValueOnce(Error('上下文暂时读取失败'));
    await mount(current, newVisitPath(2, source));
    await showArchived(draft({ customerGroupId: 2, textInput: '归档正文' }));
    const storage = deferred<string>();
    api.storeFile.mockReturnValueOnce(storage.promise);
    api.busy.mockClear();
    const continueButton = button('继续当前草稿');
    await act(async () => {
      continueButton.click();
      continueButton.click();
    });
    expect(api.busy).toHaveBeenCalledWith(true);
    expect(api.busy.mock.lastCall?.[0]).toBe(true);
    expect(api.storeFile).toHaveBeenCalledOnce();
    expect(api.storeFile.mock.calls[0]?.slice(0, 2)).toEqual([7, file]);
    expect(api.replace).not.toHaveBeenCalled();
    expect(button('恢复草稿').disabled).toBe(true);
    expect(button('导入此浏览器旧草稿').disabled).toBe(true);
    await click('恢复草稿');
    await click('导入此浏览器旧草稿');
    expect(api.read).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
    expect(currentText()).toBe('保留现稿正文');
    await act(async () => storage.resolve('continued-file'));
    expect(api.replace).toHaveBeenCalledOnce();
    expect(api.replace).toHaveBeenCalledWith(expect.objectContaining({
      customerGroupId: 1, customerName: '保留客户甲', textInput: '保留现稿正文',
      audioStorageId: 'continued-file', handledContextKey: 'default',
    }));
    expect(loadSavedState(7)).toMatchObject({ customerGroupId: 1, audioStorageId: 'continued-file', textInput: '保留现稿正文' });
    expect(api.busy.mock.lastCall?.[0]).toBe(false);
    expect(api.archive).not.toHaveBeenCalled();
  });

  it('releases continue-current busy state after file persistence fails and retains the current draft', async () => {
    const current = draft({
      customerGroupId: 1, customerName: '客户甲', textInput: '不能丢的现稿', file: new File(['audio'], '保留.wav'),
    });
    saveState(7, current);
    api.master.mockRejectedValueOnce(Error('上下文读取失败'));
    await mount(current, newVisitPath(2, source));
    api.storeFile.mockRejectedValueOnce(Error('原件保存失败'));
    api.busy.mockClear();
    await click('继续当前草稿');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('原件保存失败');
    expect(api.busy.mock.calls.map(call => call[0])).toEqual([true, false]);
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentText()).toBe('不能丢的现稿');
    expect(loadSavedState(7)?.customerGroupId).toBe(1);
  });

  it('disables continue-current and reload actions when the parent becomes blocked', async () => {
    const current = draft({ customerGroupId: 1, textInput: '保留现稿正文' });
    api.master.mockRejectedValueOnce(Error('上下文读取失败'));
    const route = newVisitPath(2, source);
    await mount(current, route);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('上下文读取失败');
    await mount(current, route, true);
    expect(button('继续当前草稿').disabled).toBe(true);
    expect(button('重新读取客户').disabled).toBe(true);
    await click('继续当前草稿');
    await click('重新读取客户');
    expect(api.master).toHaveBeenCalledOnce();
    expect(api.storeFile).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentText()).toBe('保留现稿正文');
  });

  it('locks the entire transition before reading an archived draft and holds the lock through confirmation', async () => {
    const current = draft({ customerGroupId: 1, customerName: '客户甲', textInput: '甲的现稿' });
    const selected = draft({ customerGroupId: 2, customerName: '客户乙', textInput: '乙的归档正文' });
    await mount(current);
    await showArchived(selected);
    const read = deferred<ArchivedDraft | null>();
    const decision = deferred<boolean>();
    api.read.mockReturnValueOnce(read.promise);
    api.confirm.mockReturnValueOnce(decision.promise);
    api.busy.mockClear();
    const restoreButton = button('恢复草稿');
    await click('恢复草稿');
    expect(api.busy.mock.lastCall?.[0]).toBe(true);
    expect(api.busy.mock.invocationCallOrder[0]).toBeLessThan(api.read.mock.invocationCallOrder[0]);
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
    expect(restoreButton.disabled).toBe(true);
    await act(async () => read.resolve(archived(selected)));
    expect(api.busy.mock.lastCall?.[0]).toBe(true);
    expect(api.replace).not.toHaveBeenCalled();
    await act(async () => decision.resolve(true));
    expect(api.replace).toHaveBeenCalledWith(expect.objectContaining({ customerGroupId: 2, textInput: '乙的归档正文' }));
    expect(api.busy.mock.lastCall?.[0]).toBe(false);
  });

  it('releases the full transition lock after an archive read fails without replacing the current draft', async () => {
    const current = draft({ customerGroupId: 1, customerName: '客户甲', textInput: '甲的现稿' });
    await mount(current);
    await showArchived(draft({ customerGroupId: 2, customerName: '客户乙' }));
    const read = deferred<ArchivedDraft | null>();
    api.read.mockReturnValueOnce(read.promise);
    api.busy.mockClear();
    await click('恢复草稿');
    expect(api.busy.mock.lastCall?.[0]).toBe(true);
    // 读取失败后的界面仍允许重试，不替换当前客户和正文。
    await act(async () => read.resolve(null));
    expect(api.busy.mock.lastCall?.[0]).toBe(false);
    expect(button('恢复草稿').disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('未找到此草稿');
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentText()).toBe('甲的现稿');
  });

  it('protects the current draft before restoring an explicitly selected archive', async () => {
    const current = draft({ customerGroupId: 1, customerName: '客户甲', textInput: '甲的现稿' });
    const selected = draft({ customerGroupId: 2, customerName: '客户乙归档名', textInput: '乙的归档原文', parsedJson: { checked: true } });
    await mount(current);
    await showArchived(selected);
    expect(api.replace).not.toHaveBeenCalled();
    await click('恢复草稿');
    expect(api.read).toHaveBeenCalledWith(7, 'archive-b');
    expect(api.master).toHaveBeenCalledWith({ groupId: 2 });
    expect(api.archive).toHaveBeenCalledWith(7, expect.objectContaining(current));
    expect(api.replace).toHaveBeenCalledWith(expect.objectContaining({ customerGroupId: 2, textInput: '乙的归档原文', parsedJson: { checked: true } }));
    expect(api.archive.mock.invocationCallOrder[0]).toBeLessThan(api.replace.mock.invocationCallOrder[0]);
    expect(currentText()).toBe('乙的归档原文');
  });

  it('preserves the current draft when access to the restored customer is denied', async () => {
    await mount(draft({ customerGroupId: 1, customerName: '客户甲', textInput: '现稿保留' }));
    await showArchived(draft({ customerGroupId: 2, customerName: '客户乙', textInput: '归档正文' }));
    api.master.mockRejectedValueOnce(Error('暂无该客户主档的查看权限'));
    await click('恢复草稿');
    expect(host.textContent).toContain('暂无该客户主档的查看权限');
    expect(api.archive).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentText()).toBe('现稿保留');
  });

  it('imports the unknown legacy draft only after a click and protects the active account draft', async () => {
    const legacy = draft({ customerGroupId: 2, customerName: '旧稿客户', mode: 'text', textInput: '旧版提取正文' });
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify(legacy));
    const current = draft({ customerGroupId: 1, customerName: '当前客户', textInput: '当前账号正文' });
    await mount(current);
    expect(currentCustomer()).toBe('当前客户');
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.master).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
    await click('导入此浏览器旧草稿');
    expect(api.archive).toHaveBeenCalledWith(7, expect.objectContaining(current));
    expect(loadSavedState(7)).toMatchObject({ customerGroupId: 2, textInput: '旧版提取正文' });
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });

  it('retains the unique legacy draft when import unmounts before its identity query completes', async () => {
    const legacy = JSON.stringify(draft({ customerGroupId: 2, customerName: '旧稿客户', textInput: '唯一旧稿正文' }));
    localStorage.setItem(LEGACY_DRAFT_KEY, legacy);
    const identity = deferred<{ id: number; canWrite: boolean }>();
    api.master.mockReturnValueOnce(identity.promise);
    await mount();
    await click('导入此浏览器旧草稿');
    expect(api.master).toHaveBeenCalledWith({ groupId: 2 });
    await act(async () => { root.unmount(); unmounted = true; });
    await act(async () => identity.resolve({ id: 2, canWrite: true }));
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBe(legacy);
    expect(loadSavedState(7)).toBeNull();
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('prevents legacy import reentry while its confirmation is pending', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify(draft({ textInput: '旧正文' })));
    const decision = deferred<boolean>();
    api.confirm.mockReturnValueOnce(decision.promise);
    await mount(draft({ textInput: '现稿' }));
    await act(async () => {
      button('导入此浏览器旧草稿').click();
      button('导入此浏览器旧草稿').click();
    });
    expect(api.confirm).toHaveBeenCalledOnce();
    await act(async () => decision.resolve(false));
    expect(api.archive).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
    expect(currentText()).toBe('现稿');
  });

  it('disables competing draft actions while customer identity is loading', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify(draft({ textInput: '旧正文' })));
    const identity = deferred<{ id: number; canWrite: boolean }>();
    api.master.mockReturnValueOnce(identity.promise);
    await mount(draft(), newVisitPath(2, source));
    expect(button('已归档草稿').disabled).toBe(true);
    expect(button('导入此浏览器旧草稿').disabled).toBe(true);
    await click('已归档草稿');
    await click('导入此浏览器旧草稿');
    expect(api.list).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
    await act(async () => identity.resolve({ id: 2, canWrite: true }));
    expect(api.master).toHaveBeenCalledOnce();
    expect(api.replace).toHaveBeenCalledOnce();
  });

  it('blocks import and archive actions during the parent operation', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify(draft({ textInput: '旧正文' })));
    await mount(draft({ textInput: '现稿' }), '/process-recording', true);
    expect(button('已归档草稿').disabled).toBe(true);
    expect(button('导入此浏览器旧草稿').disabled).toBe(true);
    await click('已归档草稿');
    await click('导入此浏览器旧草稿');
    expect(api.list).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.replace).not.toHaveBeenCalled();
  });
});
