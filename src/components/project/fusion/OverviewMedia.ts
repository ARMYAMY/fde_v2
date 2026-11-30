function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("fde-project-fusion-media", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readProjectMedia(
  userId: number,
  projectId: number,
  id: string
): Promise<Blob | undefined> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const request = db
        .transaction("images")
        .objectStore("images")
        .get([userId, projectId, id]);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function writeProjectMedia(
  userId: number,
  projectId: number,
  files: ReadonlyMap<string, Blob>,
  remove: string[]
) {
  if (!files.size && !remove.length) return;
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("images", "readwrite");
      const store = tx.objectStore("images");
      for (const [id, file] of files) store.put(file, [userId, projectId, id]);
      for (const id of remove) store.delete([userId, projectId, id]);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error("本地图片保存失败"));
    });
  } finally {
    db.close();
  }
}

export {
  readProjectMedia as readArchitectureImage,
  writeProjectMedia as writeArchitectureImages,
};
