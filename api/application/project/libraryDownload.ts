import { hasProjectGrant } from "../../../db/repositories/access/grants";
import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { isLibrarySourceActive } from "../../../domain/project/libraryAvailability";
import { findLibraryOriginal } from "../../../db/repositories/project/libraryDownload";
import { readLibraryOriginal } from "../../core/project/readLibraryOriginal";
import { requireProjectAccess } from "../../services/projectMemoryAccess";

export async function downloadLibraryOriginal(
  id: number,
  root: string,
  currentActor: () => Promise<ProjectActor | null>,
  expected?: { projectId: number; storageKey: string; fileSize: number | null; fileSha256: string | null }
) {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new TRPCError({ code: "BAD_REQUEST", message: "资料编号无效" });
  async function authorize() {
    const actor = await currentActor();
    if (!actor) throw new TRPCError({ code: "UNAUTHORIZED", message: "请重新登录" });
    const item = findLibraryOriginal(id);
    if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "文件不存在" });
    const access = await requireProjectAccess(actor, item.projectId, "read");
    // The expected snapshot belongs to bulk ZIP export, not a single-file download.
    if (!access.canReadRaw && (expected || !hasProjectGrant(actor.id, item.projectId)))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "当前账号无权下载该项目原文件",
      });
    const current = findLibraryOriginal(id);
    if (!current || current.projectId !== item.projectId || !isLibrarySourceActive(current) || !current.storageKey)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "资料已归档或没有可下载的原文件",
      });
    if (expected && (current.projectId !== expected.projectId || current.storageKey !== expected.storageKey ||
      current.fileSize !== expected.fileSize || current.fileSha256 !== expected.fileSha256))
      throw new TRPCError({ code: "CONFLICT", message: "资料已变化，请刷新清单后重新导出" });
    return current;
  }
  const item = await authorize();
  const result = await readLibraryOriginal(root, item.storageKey!, item);
  // File I/O yields: permissions, account or document lifecycle may have changed.
  const latest = await authorize();
  if (
    latest.projectId !== item.projectId ||
    latest.storageKey !== item.storageKey ||
    latest.fileSha256 !== item.fileSha256 ||
    latest.fileSize !== item.fileSize
  )
    throw new TRPCError({ code: "CONFLICT", message: "原文件已变化，请重新下载" });
  return {
    ...result,
    name: latest.originalFileName || "download",
    mimeType: latest.mimeType,
  };
}
