import { normalizeLibraryName } from "../../../domain/project/libraryMetadata";
import { beginLibraryOperation, failLibraryOperation, verifySavedUpload, type LibraryUploadGuard } from "./libraryUploadOperation";
import { createHash, randomUUID } from "node:crypto";
import { storeLibraryOriginal } from "../../core/project/storeLibraryOriginal";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { registerOriginal } from "../../../db/repositories/project/libraryUpload";
import type { ProjectActor } from "../../../domain/project/access";
import { requireProjectAccess } from "../../services/projectMemoryAccess";
import { verifiedLibraryMime } from "../../core/project/libraryFormat";
import {
  libraryFileLimit,
  libraryStages,
} from "../../../contracts/libraryUpload";

export async function saveLibraryUpload(
  actor: ProjectActor,
  form: FormData,
  root: string,
  guard?: LibraryUploadGuard
) {
  const file = form.get("file");
  const projectId = Number(form.get("projectId"));
  const version = Number(form.get("expectedProjectVersion"));
  let title = String(form.get("title") ?? "").trim();
  const occurredAt = new Date(String(form.get("occurredAt") ?? ""));
  const stage = form.get("materialStage");
  const operationId = String(form.get("operationId") ?? randomUUID()).toLowerCase();
  const replaces = form.has("replacesSourceDocumentId")
    ? Number(form.get("replacesSourceDocumentId"))
    : null;
  if (
    projectId <= 0 ||
    version < 0 ||
    (replaces !== null && (!Number.isSafeInteger(replaces) || replaces <= 0))
  )
    throw new TRPCError({ code: "BAD_REQUEST", message: "上传参数无效" });
  if (
    !(file instanceof File) ||
    form.getAll("file").length !== 1 ||
    !Number.isSafeInteger(projectId) ||
    !form.has("expectedProjectVersion") ||
    !Number.isSafeInteger(version) ||
    !title ||
    title.length > 200 ||
    !Number.isFinite(+occurredAt) ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operationId) ||
    (stage !== null && !libraryStages.includes(String(stage)))
  )
    throw new TRPCError({ code: "BAD_REQUEST", message: "上传参数无效" });
  if (!file.size || file.size > libraryFileLimit)
    throw new TRPCError({
      code: "PAYLOAD_TOO_LARGE",
      message: "文件须非空且不超过50 MiB",
    });
  if (
    file.name.length > 200 ||
    /[\\/]/.test(file.name) ||
    [...file.name].some(ch => ch.charCodeAt(0) < 32)
  )
    throw new TRPCError({ code: "BAD_REQUEST", message: "文件名无效" });
  await requireProjectAccess(actor, projectId, "edit");
  const bytes = Buffer.from(await file.arrayBuffer());
  const extension = path.extname(file.name).slice(1).toLowerCase();
  const mimeType = verifiedLibraryMime(extension, bytes);
  if (!mimeType)
    throw new TRPCError({
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "文件内容与格式不匹配",
    });
  try { title = normalizeLibraryName(title, file.name); }
  catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: (error as Error).message }); }
  const fileSha256 = createHash("sha256").update(bytes).digest("hex");
  if (guard && (bytes.length !== file.size || fileSha256 !== guard.sha256))
    throw new TRPCError({ code: "BAD_REQUEST", message: "原件与上传声明不一致" });
  // Web retries allow a refreshed version. A controlled delivery binds the whole original intent.
  const fingerprint = guard?.fingerprint ?? createHash("sha256").update(JSON.stringify([
    projectId, title, occurredAt.toISOString(), stage, replaces,
    String(form.get("summary") || "").trim(), file.name, file.size, fileSha256,
  ])).digest("hex");
  const operation = beginLibraryOperation(actor, projectId, operationId, fingerprint, guard?.revalidate);
  async function confirmDuplicate(original: NonNullable<typeof operation.replay>) {
    const { item, projectVersion, receipt } = await verifySavedUpload(actor, projectId, operationId, root,
      { token: operation.token, fingerprint }, original, fileSha256, guard?.revalidate);
    // For MCP, duplicate describes the original outcome, even when its response was lost.
    return { item, duplicate: guard ? receipt.duplicate === true : true, operationId, projectVersion };
  }
  if (operation.replay) return confirmDuplicate(operation.replay);
  try {
    const result = await storeLibraryOriginal(
      root,
      projectId,
      extension,
      bytes,
      operationId,
      key =>
        registerOriginal(
          actor,
          {
            projectId,
            title,
            occurredAt,
            materialStage: stage === null ? null : String(stage),
            summary: String(form.get("summary") || "").trim() || null,
            originalFileName: file.name,
            mimeType,
            fileSize: file.size,
            fileSha256,
            replacesSourceDocumentId: replaces,
          },
          version,
          key,
          operationId,
          operation,
          guard?.revalidate
        )
    );
    return result.duplicate ? await confirmDuplicate(result.item) : result;
  } catch (error) {
    failLibraryOperation(operation.key, operation.token);
    throw error;
  }
}
