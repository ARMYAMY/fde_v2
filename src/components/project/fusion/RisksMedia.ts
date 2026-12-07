export type RiskImage = { id: string; name: string };
export type RiskExtras = Record<
  string,
  { collaborators?: number[]; images?: RiskImage[]; hidden?: boolean }
>;

async function openMedia(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("fde-project-risk-media", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

type MediaKey = [number, number, number, string];

async function withImageStore<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
) {
  const db = await openMedia();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("images", mode);
      const req = action(tx.objectStore("images"));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () =>
        reject(tx.error ?? req.error ?? new Error("图片存储操作未完成"));
      tx.onerror = () => reject(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

export async function readRiskImage(
  userId: number,
  projectId: number,
  riskId: number,
  imageId: string
): Promise<Blob | undefined> {
  return withImageStore("readonly", store =>
    store.get([userId, projectId, riskId, imageId])
  );
}

export function saveRiskImage(key: MediaKey, file: File) {
  return withImageStore("readwrite", store => store.put(file, key));
}

export function dropRiskImage(key: MediaKey) {
  return withImageStore("readwrite", store => store.delete(key));
}
