import path from "node:path";
import { lstat, realpath, unlink } from "node:fs/promises";
import { readLibraryOriginal } from "./readLibraryOriginal";

type Original = {
  storageKey: string;
  fileSize: number | null;
  fileSha256: string | null;
};

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export function isLibraryOriginalKey(key: string): boolean {
  return /^[1-9]\d*\/[a-zA-Z0-9._-]+$/.test(key) &&
    ![".", ".."].includes(path.posix.basename(key));
}

// The caller owns a committed cleanup intent for this immutable, server-generated key.
// Missing storage roots or project directories are not proof of successful deletion.
export async function cleanLibraryOriginal(root: string, original: Original): Promise<void> {
  const key = original.storageKey;
  if (!isLibraryOriginalKey(key)) {
    throw Error("原文件标识无效");
  }
  const directory = await realpath(root);
  const parent = path.join(directory, path.posix.dirname(key));
  if (await realpath(parent) !== parent) throw Error("原文件目录已改变");
  const target = path.join(parent, path.posix.basename(key));
  const before = await lstat(target, { bigint: true }).catch(error => {
    if (missing(error)) return null;
    throw error;
  });
  if (!before) return;
  if (!before.isFile() || before.nlink !== BigInt(1)) throw Error("原文件类型已改变");
  await readLibraryOriginal(directory, key, original);
  const current = await lstat(target, { bigint: true });
  if (before.dev !== current.dev || before.ino !== current.ino ||
      before.ctimeNs !== current.ctimeNs || await realpath(parent) !== parent) {
    throw Error("原文件已改变，无法清理");
  }
  await unlink(target);
}
