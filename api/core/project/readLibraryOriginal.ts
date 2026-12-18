import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { TRPCError } from "@trpc/server";

/** Read the registered original once; never parse or reconstruct its contents. */
export async function readLibraryOriginal(
  root: string,
  key: string,
  expected: { fileSize: number | null; fileSha256: string | null }
) {
  try {
    const directory = await realpath(root);
    const target = path.resolve(directory, key);
    if (
      !target.startsWith(directory + path.sep) ||
      (await realpath(target)) !== target
    )
      throw new TRPCError({ code: "BAD_REQUEST", message: "原文件路径无效" });
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.nlink !== 1)
        throw new TRPCError({ code: "BAD_REQUEST", message: "原文件类型无效" });
      if (expected.fileSize !== null && before.size !== expected.fileSize)
        throw new TRPCError({
          code: "CONFLICT",
          message: "原文件完整性校验失败，请联系项目负责人",
        });
      const bytes = await handle.readFile();
      const after = await handle.stat();
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (
        bytes.length !== before.size ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs ||
        (expected.fileSha256 !== null &&
          sha256 !== expected.fileSha256.toLowerCase())
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "原文件完整性校验失败，请联系项目负责人",
        });
      return { bytes, sha256 };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "原文件缺失，请联系项目负责人",
      });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "原文件读取失败，请重试或联系项目负责人",
    });
  }
}
