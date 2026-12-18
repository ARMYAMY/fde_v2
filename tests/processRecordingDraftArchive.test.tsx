// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  archiveDraft, hydrateDraft, listArchivedDrafts, readArchivedDraft, readDraftFile, storeDraftFile,
} from '../src/features/knowledge-pack/draftArchive';
import {
  clearSavedState, draftStorageKey, initialState, LEGACY_DRAFT_KEY, loadSavedState,
  normalizeDraft, readDraft, restoreDraft, saveState,
} from '../src/features/knowledge-pack/recordingDraft';
import type { RecordingDraft } from '../src/features/knowledge-pack/recordingDraft';

function draft(overrides: Partial<RecordingDraft> = {}): RecordingDraft {
  return { ...initialState, ...overrides };
}

type StoredEntry = {
  id: string;
  userId: number;
  savedAt?: number;
  state?: RecordingDraft;
  file?: File;
};

// 控制请求与事务事件，验证提交时序和账号边界。真实 File 克隆由浏览器 E2E 验证。
function indexedDbHarness() {
  const entries = { drafts: new Map<string, StoredEntry>(), draftFiles: new Map<string, StoredEntry>() };
  let selected = entries.drafts;
  let pendingWrite: StoredEntry | null = null;
  const request = {
    result: undefined as unknown,
    onsuccess: null as (() => void) | null,
  };
  const getAll = vi.fn((userId: number) => {
    request.result = [...selected.values()].filter(entry => entry.userId === userId);
    return request;
  });
  const store = {
    createIndex: vi.fn(),
    index: vi.fn(() => ({ getAll })),
    add: vi.fn((entry: StoredEntry) => {
      pendingWrite = entry;
      request.result = entry.id;
      return request;
    }),
    get: vi.fn((id: string) => {
      request.result = selected.get(id);
      return request;
    }),
  };
  const abort = vi.fn();
  const transaction = {
    objectStore: vi.fn(() => store), abort,
    error: null as DOMException | null,
    oncomplete: null as (() => void) | null,
    onabort: null as (() => void) | null,
  };
  abort.mockImplementation(() => {
    pendingWrite = null;
    queueMicrotask(() => transaction.onabort?.());
  });
  const database = {
    createObjectStore: vi.fn(() => store),
    close: vi.fn(),
    onversionchange: null as (() => void) | null,
    transaction: vi.fn((name: keyof typeof entries) => {
      selected = entries[name];
      pendingWrite = null;
      transaction.error = null;
      return transaction;
    }),
  };
  const openRequest = {
    result: database, transaction,
    error: null as DOMException | null,
    onsuccess: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onblocked: null as (() => void) | null,
    onupgradeneeded: null as (() => void) | null,
  };
  const open = vi.fn(() => openRequest);
  vi.stubGlobal('indexedDB', { open });
  async function start() {
    openRequest.onsuccess?.();
    await Promise.resolve();
  }
  function complete() {
    if (pendingWrite) selected.set(pendingWrite.id, pendingWrite);
    pendingWrite = null;
    transaction.oncomplete?.();
  }
  async function finish<T>(pending: Promise<T>): Promise<T> {
    await start();
    complete();
    return pending;
  }
  return { entries, request, store, getAll, transaction, database, openRequest, open, start, complete, finish };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('recording draft recovery', () => {
  it('restores a legacy single text file as one ready entry', () => {
    const restored = normalizeDraft({ mode: 'text', textFileName: '旧材料.txt', textInput: '旧正文' });
    expect(restored.state.textFiles).toEqual([{
      id: 'legacy-text-file', name: '旧材料.txt', size: 0, status: 'ready', text: '旧正文',
    }]);
    expect(restored.state.textInput).toBe('旧正文');
  });

  it('recovers ordered multi-file text and marks interrupted reads invalid without changing the source', () => {
    const saved = draft({ mode: 'text', textInput: '过期合并值', textFileStatus: 'reading', textFiles: [
      { id: 'a', name: '甲.txt', size: 4, status: 'ready', text: '甲正文' },
      { id: 'b', name: '乙.txt', size: 4, status: 'reading', text: '' },
      { id: 'c', name: '丙.txt', size: 4, status: 'ready', text: '丙正文' },
    ] });
    const restored = normalizeDraft(saved).state;
    expect(restored.textInput).toBe('甲正文\n\n丙正文');
    expect(restored.textFiles.map(file => file.id)).toEqual(['a', 'b', 'c']);
    expect(restored.textFiles[1]).toMatchObject({ status: 'invalid', error: expect.stringContaining('中断') });
    expect(restored).toMatchObject({ textFileStatus: 'invalid', error: expect.stringContaining('中断') });
    expect(saved.textFiles[1].status).toBe('reading');
  });

  it.each(['transcribing', 'processing'] as const)('normalizes interrupted %s while retaining customer and source text', step => {
    const saved = draft({
      step, customerGroupId: 71, customerName: '合成客户', textInput: '保留正文',
      transcript: { text: '保留转写', duration: 1, audio_info: { duration: 1, format: 'wav' } },
      rawResponse: '未完成结果', parsedJson: { stale: true },
      file: new File(['audio'], '会谈.wav'),
    });
    expect(saveState(7, saved)).toBe(true);
    const restored = restoreDraft(7);
    expect(restored.interrupted).toBe(step);
    expect(restored.state).toMatchObject({
      step: 'upload', file: null, rawResponse: '', parsedJson: null,
      customerGroupId: 71, customerName: '合成客户', textInput: '保留正文', transcript: { text: '保留转写' },
    });
    expect(saved.step).toBe(step);
  });

  it('reconstructs multi-file text from the account-scoped persisted entries', () => {
    const saved = draft({ mode: 'text', textInput: '甲正文\n\n乙正文', textFiles: [
      { id: 'a', name: '甲.txt', size: 4, status: 'ready', text: '甲正文' },
      { id: 'b', name: '乙.txt', size: 4, status: 'ready', text: '乙正文' },
    ] });
    expect(saveState(7, saved)).toBe(true);
    expect(loadSavedState(7)?.textInput).toBe('');
    expect(restoreDraft(7).state.textInput).toBe('甲正文\n\n乙正文');
    expect(restoreDraft(7).state.textFiles).toEqual(saved.textFiles);
  });

  it('isolates account keys and preserves another submission when clearing', () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify({ customerName: '待认领旧稿' }));
    expect(loadSavedState(7)).toBeNull();
    expect(draftStorageKey(7)).not.toBe(draftStorageKey(8));
    saveState(7, draft({ customerName: '客户甲', materialSubmissionId: 'request-a' }));
    saveState(8, draft({ customerName: '客户乙' }));
    clearSavedState(7, 'request-b');
    expect(loadSavedState(7)?.customerName).toBe('客户甲');
    clearSavedState(7, 'request-a');
    expect(loadSavedState(7)).toBeNull();
    expect(loadSavedState(8)?.customerName).toBe('客户乙');
    expect(readDraft(LEGACY_DRAFT_KEY)?.customerName).toBe('待认领旧稿');
  });

  it('reports local storage failure while preserving the previous persisted and current in-memory draft', () => {
    saveState(7, draft({ textInput: '已保存正文' }));
    const current = draft({ textInput: '页内新正文', file: new File(['audio'], '保留.wav') });
    const storage = localStorage;
    const write = vi.fn(() => { throw new DOMException('Full', 'QuotaExceededError'); });
    vi.stubGlobal('localStorage', {
      getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage), setItem: write,
    });
    expect(saveState(7, current)).toBe(false);
    expect(write).toHaveBeenCalledOnce();
    expect(loadSavedState(7)?.textInput).toBe('已保存正文');
    expect(current.textInput).toBe('页内新正文');
    expect(current.file?.name).toBe('保留.wav');
  });

  it('ignores malformed and array-shaped persisted values', () => {
    localStorage.setItem(draftStorageKey(7), '{broken');
    expect(loadSavedState(7)).toBeNull();
    localStorage.setItem(draftStorageKey(7), '[]');
    expect(loadSavedState(7)).toBeNull();
  });
});

describe('recording draft archive storage', () => {
  it('creates both stores and waits for transaction completion before confirming an archive', async () => {
    const idb = indexedDbHarness();
    const settled = vi.fn();
    const pending = archiveDraft(7, draft({ customerName: '客户甲' }));
    void pending.then(settled, settled);
    idb.openRequest.onupgradeneeded?.();
    expect(idb.open).toHaveBeenCalledWith('fde-recording-drafts', 1);
    expect(idb.database.createObjectStore.mock.calls).toEqual([
      ['drafts', { keyPath: 'id' }], ['draftFiles', { keyPath: 'id' }],
    ]);
    expect(idb.store.createIndex).toHaveBeenCalledWith('userId', 'userId');
    await idb.start();
    idb.request.onsuccess?.();
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(idb.database.close).not.toHaveBeenCalled();
    idb.complete();
    const archived = await pending;
    expect(archived).toMatchObject({ userId: 7, state: { customerName: '客户甲' } });
    expect(archived.id).toEqual(expect.any(String));
    expect(archived.savedAt).toEqual(expect.any(Number));
    expect(idb.database.close).toHaveBeenCalledOnce();
  });

  it('rejects an aborted transaction after a request succeeds and retains previous archives', async () => {
    const idb = indexedDbHarness();
    idb.entries.drafts.set('older', { id: 'older', userId: 7, savedAt: 1, state: draft() });
    const failure = new DOMException('Full', 'QuotaExceededError');
    const pending = archiveDraft(7, draft({ textInput: '新正文' }));
    const rejected = expect(pending).rejects.toBe(failure);
    await idb.start();
    idb.request.onsuccess?.();
    idb.transaction.error = failure;
    idb.transaction.abort();
    await rejected;
    expect([...idb.entries.drafts.keys()]).toEqual(['older']);
    expect(idb.database.close).toHaveBeenCalledOnce();
  });

  it('rejects synchronous clone failures and closes the connection', async () => {
    const idb = indexedDbHarness();
    const failure = new DOMException('Uncloneable', 'DataCloneError');
    idb.store.add.mockImplementationOnce(() => { throw failure; });
    const pending = archiveDraft(7, draft());
    const rejected = expect(pending).rejects.toBe(failure);
    await idb.start();
    await rejected;
    expect(idb.transaction.abort).toHaveBeenCalledOnce();
    expect(idb.database.close).toHaveBeenCalledOnce();
    expect(idb.entries.drafts.size).toBe(0);
  });

  it('checks ownership again when reading an archive and sorts only this account archives', async () => {
    const idb = indexedDbHarness();
    const entries = [
      { id: 'old', userId: 7, savedAt: 10, state: draft() },
      { id: 'foreign', userId: 8, savedAt: 40, state: draft({ textInput: '其他账号材料' }) },
      { id: 'new', userId: 7, savedAt: 30, state: draft() },
    ];
    for (const entry of entries) idb.entries.drafts.set(entry.id, entry);
    expect(await idb.finish(readArchivedDraft(7, 'foreign'))).toBeNull();
    expect(await idb.finish(readArchivedDraft(7, 'missing'))).toBeNull();
    expect(await idb.finish(readArchivedDraft(7, 'new'))).toEqual(entries[2]);
    const pending = listArchivedDrafts(7);
    await idb.start();
    // 即使底层返回了其他账号的条目，公开函数仍须核对归属。
    idb.request.result = entries;
    idb.complete();
    expect((await pending).map(entry => entry.id)).toEqual(['new', 'old']);
    expect(idb.getAll).toHaveBeenCalledWith(7);
  });

  it('appends files under distinct IDs so earlier files remain readable and rejects cross-account reads', async () => {
    const idb = indexedDbHarness();
    const first = new File(['first'], '原录音.wav', { lastModified: 100 });
    const second = new File(['second'], '新材料.txt', { lastModified: 200 });
    const firstId = await idb.finish(storeDraftFile(7, first));
    const secondId = await idb.finish(storeDraftFile(7, second));
    expect(secondId).not.toBe(firstId);
    expect(idb.entries.draftFiles.size).toBe(2);
    expect(await idb.finish(readDraftFile(7, firstId))).toMatchObject({ name: first.name, size: first.size, lastModified: 100 });
    expect(await idb.finish(readDraftFile(7, secondId))).toMatchObject({ name: second.name, size: second.size, lastModified: 200 });
    expect(await idb.finish(readDraftFile(8, firstId))).toBeNull();
    expect(await idb.finish(readDraftFile(7, 'missing'))).toBeNull();
  });

  it('keeps an earlier file readable when storing the next file aborts', async () => {
    const idb = indexedDbHarness();
    const firstId = await idb.finish(storeDraftFile(7, new File(['first'], '原文件.wav')));
    const failure = new DOMException('Full', 'QuotaExceededError');
    const pending = storeDraftFile(7, new File(['next'], '新文件.wav'));
    const rejected = expect(pending).rejects.toBe(failure);
    await idb.start();
    idb.transaction.error = failure;
    idb.transaction.abort();
    await rejected;
    expect(idb.entries.draftFiles.size).toBe(1);
    expect(await idb.finish(readDraftFile(7, firstId))).toMatchObject({ name: '原文件.wav' });
  });

  it('persists a file under its preallocated ID before parsing starts', async () => {
    const idb = indexedDbHarness();
    const file = new File(['unparsed-original'], '读取中的原件.docx');
    const id = 'fixture-preallocated-file';
    expect(await idb.finish(storeDraftFile(7, file, id))).toBe(id);
    expect(await idb.finish(readDraftFile(7, id))).toMatchObject({ name: file.name, size: file.size });
    expect(idb.store.get).toHaveBeenCalledWith(id);
  });

  it.each(['audio', 'text'] as const)('rejects hydration with a missing %s original while preserving the draft', async mode => {
    const idb = indexedDbHarness();
    const current = draft(mode === 'audio'
      ? { audioStorageId: 'missing-original', audioFileInfo: { name: '原件.wav', size: 4, lastModified: 1 }, textInput: '保留正文' }
      : { mode: 'text', textInput: '保留正文', textFiles: [
        { id: 'text', name: '原件.docx', size: 4, status: 'ready', text: '保留正文', fileStorageId: 'missing-original' },
      ] });
    await expect(idb.finish(hydrateDraft(7, current))).rejects.toThrow('暂时无法读取');
    expect(current.file).toBeNull();
    expect(current.textInput).toBe('保留正文');
    expect(idb.entries.draftFiles.size).toBe(0);
    expect(idb.store.get).toHaveBeenCalledWith('missing-original');
    expect(idb.database.close).toHaveBeenCalledOnce();
  });

  it('rejects unavailable storage and closes a late connection after a blocked open', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(listArchivedDrafts(7)).rejects.toThrow('浏览器无法使用草稿存储');
    const idb = indexedDbHarness();
    const pending = listArchivedDrafts(7);
    const rejected = expect(pending).rejects.toThrow('其他页面占用');
    idb.openRequest.onblocked?.();
    await rejected;
    idb.openRequest.onsuccess?.();
    expect(idb.database.close).toHaveBeenCalledOnce();
  });

  it('closes on version changes and rejects database open errors', async () => {
    const idb = indexedDbHarness();
    await idb.finish(listArchivedDrafts(7));
    idb.database.close.mockClear();
    idb.database.onversionchange?.();
    expect(idb.database.close).toHaveBeenCalledOnce();
    const failure = new DOMException('Unavailable', 'UnknownError');
    const pending = listArchivedDrafts(7);
    const rejected = expect(pending).rejects.toBe(failure);
    idb.openRequest.error = failure;
    idb.openRequest.onerror?.();
    await rejected;
  });
});
