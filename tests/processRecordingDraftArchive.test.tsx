// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  archiveDraft, commitDraftFiles, hydrateDraft, listArchivedDrafts, readArchivedDraft, readDraftFile, storeDraftFile,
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
  type StoreName = keyof typeof entries;
  type Request = { result: unknown; onsuccess: (() => void) | null };
  let latest: Request = { result: undefined, onsuccess: null };
  let requests: Request[] = [];
  let staged = { ...entries };
  let active = false;
  let aborted = false;
  let pendingOpen = false;
  const request = (result: unknown) => {
    latest = { result, onsuccess: null };
    requests.push(latest);
    return latest;
  };
  const getAll = vi.fn(function (this: StoreName, userId: number) {
    return request([...staged[this].values()].filter(entry => entry.userId === userId));
  });
  const store = {
    createIndex: vi.fn(),
    index: vi.fn(function (this: StoreName) { return { getAll: getAll.bind(this) }; }),
    add: vi.fn(function (this: StoreName, entry: StoredEntry) {
      if (staged[this].has(entry.id)) throw new DOMException('Duplicate', 'ConstraintError');
      staged[this].set(entry.id, entry);
      return request(entry.id);
    }),
    put: vi.fn(function (this: StoreName, entry: StoredEntry) {
      staged[this].set(entry.id, entry);
      return request(entry.id);
    }),
    get: vi.fn(function (this: StoreName, id: string) { return request(staged[this].get(id)); }),
    delete: vi.fn(function (this: StoreName, id: string) { staged[this].delete(id); return request(undefined); }),
  };
  const objectStore = (name: StoreName) => ({
    createIndex: store.createIndex,
    index: store.index.bind(name), add: store.add.bind(name), put: store.put.bind(name),
    get: store.get.bind(name), delete: store.delete.bind(name),
  });
  const abort = vi.fn();
  const transaction = {
    objectStore: vi.fn(objectStore), abort,
    error: null as DOMException | null,
    oncomplete: null as (() => void) | null,
    onabort: null as (() => void) | null,
  };
  abort.mockImplementation(() => {
    aborted = true; active = false;
    queueMicrotask(() => transaction.onabort?.());
  });
  const database = {
    createObjectStore: vi.fn(objectStore), close: vi.fn(),
    onversionchange: null as (() => void) | null,
    transaction: vi.fn((_names: StoreName | StoreName[]) => {
      staged = { drafts: new Map(entries.drafts), draftFiles: new Map(entries.draftFiles) };
      requests = []; active = true; aborted = false; transaction.error = null;
      return transaction;
    }),
  };
  const openRequest = {
    result: database, transaction, error: null as DOMException | null,
    onsuccess: null as (() => void) | null, onerror: null as (() => void) | null,
    onblocked: null as (() => void) | null, onupgradeneeded: null as (() => void) | null,
  };
  const open = vi.fn(() => { pendingOpen = true; return openRequest; });
  vi.stubGlobal('indexedDB', { open });
  async function start() {
    if (pendingOpen) { pendingOpen = false; openRequest.onsuccess?.(); }
    await Promise.resolve();
  }
  function complete() {
    if (!active) return;
    while (requests.length && !aborted) requests.shift()!.onsuccess?.();
    if (aborted) return;
    for (const name of ['drafts', 'draftFiles'] as const) {
      entries[name].clear();
      for (const [id, entry] of staged[name]) entries[name].set(id, entry);
    }
    active = false;
    transaction.oncomplete?.();
  }
  async function finish<T>(pending: Promise<T>): Promise<T> {
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    for (let turn = 0; turn < 20 && !settled; turn++) {
      await start(); complete();
      await Promise.resolve(); await Promise.resolve();
    }
    if (!settled) throw Error('The synthetic storage operation did not settle');
    return pending;
  }
  return { entries, get request() { return latest; }, store, getAll, transaction, database, openRequest, open, start, complete, finish };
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

  it('reuses a verified file ID and rejects another account or a changed original', async () => {
    const idb = indexedDbHarness();
    const file = new File(['original'], '原件.txt', { type: 'text/plain', lastModified: 10 });
    const id = await idb.finish(storeDraftFile(7, file, 'stable-original'));
    expect(await idb.finish(storeDraftFile(7, file, id))).toBe(id);
    expect(idb.store.add).toHaveBeenCalledOnce();
    await expect(idb.finish(storeDraftFile(8, file, id))).rejects.toThrow('归属');
    await expect(idb.finish(storeDraftFile(7, new File(['changed'], '另一个原件.txt'), id))).rejects.toThrow('不一致');
    expect(idb.entries.draftFiles.size).toBe(1);
    expect(idb.entries.draftFiles.get(id)?.userId).toBe(7);
  });

  it('preserves the current draft when an existing-original read fails even with an in-memory file', async () => {
    const idb = indexedDbHarness();
    const file = new File(['original'], '原件.txt');
    const id = await idb.finish(storeDraftFile(7, file));
    const failure = new DOMException('Unreadable', 'UnknownError');
    idb.store.get.mockImplementationOnce(() => { throw failure; });
    const accepted = vi.fn(() => true);
    const current = draft({ textInput: '保留正文', textFiles: [
      { id: 'entry', name: file.name, size: file.size, status: 'ready', text: '保留正文', originalFile: file, fileStorageId: id },
    ] });
    await expect(idb.finish(commitDraftFiles(7, current, accepted))).rejects.toBe(failure);
    expect(accepted).not.toHaveBeenCalled();
    expect(idb.entries.draftFiles.size).toBe(1);
    expect(current.textInput).toBe('保留正文');
    expect(current.textFiles[0].originalFile).toBe(file);
  });

  it('archives only references and reuses both originals when an unchanged in-memory draft is retried', async () => {
    const idb = indexedDbHarness();
    const audio = new File(['audio'], '会谈.wav', { lastModified: 10 });
    const text = new File(['text'], '材料.txt', { lastModified: 20 });
    const current = draft({ file: audio, textFiles: [
      { id: 'entry', name: text.name, size: text.size, status: 'ready', text: 'text', originalFile: text },
    ] });
    const first = await idb.finish(archiveDraft(7, current));
    const second = await idb.finish(archiveDraft(7, current));
    expect(idb.entries.draftFiles.size).toBe(2);
    expect(idb.entries.drafts.size).toBe(2);
    expect(first.state.file).toBeNull();
    expect(first.state.textFiles[0].originalFile).toBeUndefined();
    expect(second.state.audioStorageId).toBe(first.state.audioStorageId);
    expect(second.state.textFiles[0].fileStorageId).toBe(first.state.textFiles[0].fileStorageId);
    expect(current.audioStorageId).toBeNull();
    expect(current.file).toBe(audio);
    const restored = await idb.finish(hydrateDraft(7, second.state));
    expect(restored.file).toBe(audio);
    expect(restored.textFiles[0].originalFile).toBe(text);
  });

  it('rolls back newly stored originals when the archive write fails', async () => {
    const idb = indexedDbHarness();
    const failure = new DOMException('Full', 'QuotaExceededError');
    const add = idb.store.add.getMockImplementation()!;
    idb.store.add.mockImplementationOnce(add).mockImplementationOnce(() => { throw failure; });
    const current = draft({ file: new File(['audio'], '未归档.wav'), textInput: '不能丢的正文' });
    await expect(idb.finish(archiveDraft(7, current))).rejects.toBe(failure);
    expect(idb.entries.draftFiles.size).toBe(0);
    expect(idb.entries.drafts.size).toBe(0);
    expect(current.file?.name).toBe('未归档.wav');
    expect(current.textInput).toBe('不能丢的正文');
  });

  it('migrates an old embedded-file archive once while retaining its identity and contents', async () => {
    const idb = indexedDbHarness();
    const file = new File(['legacy'], '旧归档.txt');
    idb.entries.drafts.set('old', { id: 'old', userId: 7, savedAt: 10, state: draft({
      textFiles: [{ id: 'entry', name: file.name, size: file.size, status: 'ready', text: 'legacy', originalFile: file }],
    }) });
    const first = await idb.finish(readArchivedDraft(7, 'old'));
    const second = await idb.finish(readArchivedDraft(7, 'old'));
    expect(first).toEqual(second);
    expect(first).toMatchObject({ id: 'old', userId: 7, savedAt: 10, state: { file: null } });
    expect(first!.state.textFiles[0].originalFile).toBeUndefined();
    expect(idb.entries.draftFiles.size).toBe(1);
    const restored = await idb.finish(hydrateDraft(7, first!.state));
    expect(restored.textFiles[0]).toMatchObject({ text: 'legacy', originalFile: file });
  });

  it('reclaims only private new files after an unaccepted commit and can retry without growing storage', async () => {
    const idb = indexedDbHarness();
    const existing = new File(['text'], '已有.txt');
    const existingId = await idb.finish(storeDraftFile(7, existing, 'existing'));
    const current = draft({ file: new File(['audio'], '新音频.wav'), textFiles: [
      { id: 'entry', name: existing.name, size: existing.size, status: 'ready', text: 'text', originalFile: existing, fileStorageId: existingId },
    ] });
    for (let retry = 0; retry < 2; retry++) {
      expect(await idb.finish(commitDraftFiles(7, current, () => false))).toBeNull();
      expect([...idb.entries.draftFiles.keys()]).toEqual([existingId]);
    }
    const saved = await idb.finish(commitDraftFiles(7, current, () => true));
    expect(saved!.audioStorageId).toEqual(expect.any(String));
    expect(saved!.textFiles[0].fileStorageId).toBe(existingId);
    expect(idb.entries.draftFiles.size).toBe(2);
  });

  it('retains originals referenced by a successful archive when the later active-state save fails', async () => {
    const idb = indexedDbHarness();
    const current = draft({ file: new File(['audio'], '保留归档.wav') });
    const first = await idb.finish(archiveDraft(7, current));
    await expect(idb.finish(commitDraftFiles(7, current, () => { throw Error('Local storage full'); }))).rejects.toThrow('Local storage full');
    const second = await idb.finish(archiveDraft(7, current));
    expect(second.state.audioStorageId).toBe(first.state.audioStorageId);
    expect(idb.entries.draftFiles.size).toBe(1);
    expect(await idb.finish(readDraftFile(7, first.state.audioStorageId!))).toBe(current.file);
  });

  it('allows a draft without originals to continue when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const current = draft({ customerName: '手填客户', textInput: '手填正文' });
    const saved = await commitDraftFiles(7, current, next => saveState(7, next));
    expect(saved).toBe(current);
    expect(loadSavedState(7)?.textInput).toBe('手填正文');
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
