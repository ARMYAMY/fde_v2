import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { projectFileRoot } from "./projectFileRoot";
import { readLibraryOriginal } from "./readLibraryOriginal";

export type LibraryRestoreOriginal = {
  storageKey: string;
  fileSize: number | null;
  fileSha256: string | null;
};
export type VerifiedRestoreOriginal = LibraryRestoreOriginal & {
  fingerprint: string;
};

function changedOriginal() {
  return new TRPCError({
    code: "CONFLICT",
    message: "原文件已变化，请重新核对后恢复",
  });
}

// The hash is checked before opening the write transaction. Cheap path and
// identity checks bind those bytes to the file present at the final transition.
function originalFingerprint(key: string) {
  try {
    const root = realpathSync(projectFileRoot());
    const target = path.resolve(root, key);
    if (!target.startsWith(root + path.sep) || realpathSync(target) !== target)
      throw new TRPCError({ code: "BAD_REQUEST", message: "原文件路径无效" });
    const stat = statSync(target, { bigint: true });
    if (!stat.isFile() || stat.nlink !== BigInt(1))
      throw new TRPCError({ code: "BAD_REQUEST", message: "原文件类型无效" });
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(
      "/"
    );
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "原文件缺失，请联系项目负责人",
      });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "原文件无法验证，请联系项目负责人",
    });
  }
}

export async function verifyRestoreOriginal(
  original: LibraryRestoreOriginal | null
): Promise<VerifiedRestoreOriginal | null> {
  if (!original) return null;
  const fingerprint = originalFingerprint(original.storageKey);
  await readLibraryOriginal(projectFileRoot(), original.storageKey, original);
  if (originalFingerprint(original.storageKey) !== fingerprint)
    throw changedOriginal();
  return { ...original, fingerprint };
}

export function requireVerifiedOriginal(
  original: LibraryRestoreOriginal | null,
  proof: VerifiedRestoreOriginal | null | undefined
) {
  if (original === null && proof === null) return;
  if (
    !original ||
    !proof ||
    original.storageKey !== proof.storageKey ||
    original.fileSize !== proof.fileSize ||
    original.fileSha256 !== proof.fileSha256 ||
    originalFingerprint(original.storageKey) !== proof.fingerprint
  )
    throw changedOriginal();
}
