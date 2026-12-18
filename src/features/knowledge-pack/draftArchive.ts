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

export async function archiveDraft(userId: number, state: RecordingDraft): Promise<ArchivedDraft> {
  const archived = { id: createBusinessId(), userId, savedAt: Date.now(), state };
  await storeRequest('drafts', 'readwrite', store => store.add(archived));
  return archived;
}

export async function listArchivedDrafts(userId: number): Promise<ArchivedDraft[]> {
  const drafts = await storeRequest<ArchivedDraft[]>(
    'drafts', 'readonly', store => store.index('userId').getAll(userId),
  );
  return drafts.filter(draft => draft.userId === userId).sort((left, right) => right.savedAt - left.savedAt);
}

export async function readArchivedDraft(userId: number, id: string): Promise<ArchivedDraft | null> {
  const draft = await storeRequest<ArchivedDraft | undefined>('drafts', 'readonly', store => store.get(id));
  return draft?.userId === userId && draft.id === id ? draft : null;
}

export async function storeDraftFile(userId: number, file: File, id = createBusinessId()): Promise<string> {
  await storeRequest('draftFiles', 'readwrite', store => store.add({ id, userId, file }));
  return id;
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

