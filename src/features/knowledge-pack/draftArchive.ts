import { createBusinessId } from '@/lib/businessId';
import { validateTextFile } from './textFiles';
import type { RecordingDraft } from './recordingDraft';

export type ArchivedDraft = {
  id: string;
  userId: number;
  savedAt: number;
  state: RecordingDraft;
};

type DraftFile = { id: string; userId: number; file: File };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('浏览器无法使用草稿存储，请保留本页材料后重试。'));
      return;
    }
    const request = indexedDB.open('fde-recording-drafts', 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      try {
        const database = request.result;
        const drafts = database.createObjectStore('drafts', { keyPath: 'id' });
        drafts.createIndex('userId', 'userId');
        database.createObjectStore('draftFiles', { keyPath: 'id' });
      } catch (error) {
        request.transaction?.abort();
        reject(error);
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('草稿存储正被其他页面占用，请关闭其他页面后重试。'));
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (blocked) database.close();
      else resolve(database);
    };
  });
}

async function storeRequest<T>(
  storeName: 'drafts' | 'draftFiles',
  mode: 'readonly' | 'readwrite',
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      let request: IDBRequest<T>;
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error('草稿存储未完成，请保留本页材料后重试。'));
      try {
        request = operation(transaction.objectStore(storeName));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  } finally {
    database.close();
  }
}

// 同一页保留的 File 在归档成功、后续切换失败后仍复用已提交的原件。
const persistedIds = new WeakMap<File, Map<number, string>>();

type FileOperations = {
  transaction: IDBTransaction;
  files: IDBObjectStore;
  fail: (error: unknown) => void;
  persist: (file: File | null | undefined, id: string | null | undefined,
    done: (id: string | undefined, original: File | null) => void) => void;
};

async function writeDraftFiles<T>(
  userId: number,
  operation: (context: FileOperations & { finish: (result: T) => void }) => void,
): Promise<{ result: T; createdFiles: { id: string; file: File }[]; remember: () => void }> {
  const database = await openDatabase();
  const createdFiles: { id: string; file: File }[] = [];
  const remembered: { file: File; id: string }[] = [];
  try {
    const result = await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(['drafts', 'draftFiles'], 'readwrite');
      const files = transaction.objectStore('draftFiles');
      let result: T;
      let failure: unknown;
      let failed = false;
      const fail = (error: unknown) => {
        if (failed) return;
        failed = true; failure = error;
        try { transaction.abort(); } catch { reject(error); }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('草稿存储未完成，请保留本页材料后重试。'));
      // 请求回调中排入后续请求，不在事务中等待解析或其他异步任务。
      const persist = (file: File | null | undefined, requestedId: string | null | undefined,
        done: (id: string | undefined, original: File | null) => void) => {
        const id = requestedId ?? (file ? persistedIds.get(file)?.get(userId) : undefined);
        const add = () => {
          if (!file) {
            if (id) throw Error('草稿原文件暂时无法读取，请保留当前内容后重试。');
            done(undefined, null);
            return;
          }
          const nextId = id ?? createBusinessId();
          files.add({ id: nextId, userId, file });
          if (!id) createdFiles.push({ id: nextId, file });
          remembered.push({ file, id: nextId });
          done(nextId, file);
        };
        if (!id) { add(); return; }
        const request = files.get(id);
        request.onsuccess = () => {
          try {
            const stored = request.result as DraftFile | undefined;
            if (!stored) { add(); return; }
            if (stored.id !== id || stored.userId !== userId || !(stored.file instanceof File)) {
              throw Error('草稿原文件归属或内容无效，请保留当前内容后重新选择原件。');
            }
            if (file && (file.name !== stored.file.name || file.size !== stored.file.size
              || file.type !== stored.file.type || file.lastModified !== stored.file.lastModified)) {
              throw Error('草稿原文件与存储编号不一致，请保留当前内容后重新选择原件。');
            }
            remembered.push({ file: file ?? stored.file, id });
            done(id, file ?? stored.file);
          } catch (error) { fail(error); }
        };
      };
      try {
        operation({ transaction, files, fail,
          finish: next => { result = next; },
          persist,
        });
      } catch (error) { fail(error); }
    });
    const remember = () => {
      for (const { file, id } of remembered) {
        const ids = persistedIds.get(file) ?? new Map<number, string>();
        ids.set(userId, id);
        persistedIds.set(file, ids);
      }
    };
    return { result, createdFiles, remember };
  } finally { database.close(); }
}

function persistState(context: FileOperations, state: RecordingDraft, done: (state: RecordingDraft) => void) {
  const next = { ...state, textFiles: state.textFiles.map(entry => ({ ...entry })) };
  let remaining = 1 + next.textFiles.length;
  const complete = () => { if (--remaining === 0) done(next); };
  context.persist(next.file, next.audioStorageId, (id, file) => {
    next.audioStorageId = id ?? null; next.file = file; complete();
  });
  next.textFiles.forEach(entry => context.persist(entry.originalFile, entry.fileStorageId, (id, file) => {
    if (file) validateTextFile(file);
    entry.fileStorageId = id; entry.originalFile = file ?? undefined; complete();
  }));
}

function archiveState(state: RecordingDraft): RecordingDraft {
  return { ...state, file: null,
    textFiles: state.textFiles.map(entry => ({ ...entry, originalFile: undefined })),
  };
}

export async function archiveDraft(userId: number, state: RecordingDraft): Promise<ArchivedDraft> {
  const id = createBusinessId();
  const savedAt = Date.now();
  const saved = await writeDraftFiles<RecordingDraft>(userId, context => persistState(context, state, next => {
    const archived = archiveState(next);
    context.transaction.objectStore('drafts').add({ id, userId, savedAt, state: archived });
    context.finish(archived);
  }));
  saved.remember();
  return { id, userId, savedAt, state: saved.result };
}

export async function listArchivedDrafts(userId: number): Promise<ArchivedDraft[]> {
  const drafts = await storeRequest<ArchivedDraft[]>(
    'drafts', 'readonly', store => store.index('userId').getAll(userId),
  );
  return drafts.filter(draft => draft.userId === userId).sort((left, right) => right.savedAt - left.savedAt);
}

export async function readArchivedDraft(userId: number, id: string): Promise<ArchivedDraft | null> {
  // 旧归档内嵌的 File 在同一事务中迁成稳定引用，反复恢复不重复迁存。
  const saved = await writeDraftFiles<ArchivedDraft | null>(userId, context => {
    const drafts = context.transaction.objectStore('drafts');
    const request = drafts.get(id);
    request.onsuccess = () => {
      try {
        const archived = request.result as ArchivedDraft | undefined;
        if (!archived || archived.id !== id || archived.userId !== userId) {
          context.finish(null); return;
        }
        if (!(archived.state.file instanceof File) && !archived.state.textFiles.some(entry => entry.originalFile instanceof File)) {
          context.finish(archived); return;
        }
        persistState(context, archived.state, next => {
          const migrated = { ...archived, state: archiveState(next) };
          drafts.put(migrated);
          context.finish(migrated);
        });
      } catch (error) { context.fail(error); }
    };
  });
  saved.remember();
  return saved.result;
}

export async function storeDraftFile(userId: number, file: File, id?: string): Promise<string> {
  const saved = await writeDraftFiles<string>(userId, context => context.persist(file, id, nextId => {
    context.finish(nextId!);
  }));
  saved.remember();
  return saved.result;
}

/** 原件先提交；活动稿未接纳时仅回收本次新建、尚未发布的文件。 */
export async function commitDraftFiles(userId: number, state: RecordingDraft,
  accept: (state: RecordingDraft) => boolean): Promise<RecordingDraft | null> {
  if (!state.file && !state.audioStorageId && !state.textFiles.some(entry => entry.originalFile || entry.fileStorageId)) {
    return accept(state) ? state : null;
  }
  const prepared = await writeDraftFiles<RecordingDraft>(userId, context => persistState(context, state, context.finish));
  let accepted = false;
  try {
    accepted = accept(prepared.result);
    if (accepted) prepared.remember();
    return accepted ? prepared.result : null;
  } finally {
    if (!accepted && prepared.createdFiles.length) {
      await writeDraftFiles(userId, context => {
        for (const { id } of prepared.createdFiles) context.files.delete(id);
        context.finish(state);
      });
    }
  }
}

export async function readDraftFile(userId: number, id: string): Promise<File | null> {
  const stored = await storeRequest<DraftFile | undefined>('draftFiles', 'readonly', store => store.get(id));
  return stored?.id === id && stored.userId === userId && stored.file instanceof File ? stored.file : null;
}

/** 先恢复可持久化原件，再归档或替换活动草稿。旧稿仅有正文时沿用已有可恢复内容。 */
export async function hydrateDraft(userId: number, draft: RecordingDraft): Promise<RecordingDraft> {
  const file = (draft.file instanceof File ? draft.file : null) ?? (draft.audioStorageId ? await readDraftFile(userId, draft.audioStorageId) : null);
  if (draft.audioStorageId && !file) throw Error('草稿音频暂时无法读取，请保留当前内容后重试。');
  const textFiles = await Promise.all(draft.textFiles.map(async entry => {
    const originalFile = (entry.originalFile instanceof File ? entry.originalFile : undefined) ?? (entry.fileStorageId ? await readDraftFile(userId, entry.fileStorageId) : undefined);
    if (entry.fileStorageId && !originalFile) throw Error('草稿原文件暂时无法读取，请保留当前内容后重试。');
    if (originalFile) validateTextFile(originalFile);
    return { ...entry, originalFile: originalFile ?? undefined };
  }));
  return { ...draft, file, textFiles };
}
