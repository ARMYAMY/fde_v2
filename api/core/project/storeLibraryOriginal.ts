import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import { createReadStream } from "node:fs";
import { TRPCError } from "@trpc/server";

export async function storeLibraryOriginal<T extends { duplicate: boolean }>(
  root: string,
  projectId: number,
  extension: string,
  bytes: Buffer,
  operationId: string,
  register: (storageKey: string) => T
): Promise<T> {
  const directory = path.join(root, String(projectId));
  await mkdir(directory, { recursive: true });
  async function checkSpace(required: number) {
    const space = await statfs(directory);
    if (space.bavail * space.bsize - required < 1024 ** 3)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "磁盘剩余空间不足1 GiB",
      });
  }
  await checkSpace(bytes.length);
  const key = projectId + "/" + randomUUID() + "." + extension;
  const target = path.join(root, key);
  const handle = await open(target, "wx", 0o600);
  let committed = false;
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await checkSpace(0);
    const result = register(key);
    committed = !result.duplicate;
    return result;
  } finally {
    if (!committed) {
      await unlink(target).catch(() =>
        console.error("library_upload_cleanup_required", {
          projectId,
          operationId,
          storageKey: key,
        })
      );
    }
  }
}

export async function verifyExistingOriginal(
  root: string,
  key: string,
  expectedHash: string
) {
  const fullPath = path.resolve(root, key);
  if (!fullPath.startsWith(path.resolve(root) + path.sep))
    throw Error("Invalid storage key");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(fullPath)) hash.update(chunk);
  if (hash.digest("hex") !== expectedHash)
    throw Error("Original integrity mismatch");
}
