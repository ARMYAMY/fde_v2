import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { libraryFileLimit, libraryStages } from "@contracts/libraryUpload";
import { libraryDisplayName, libraryStage } from "../../../../domain/project/libraryMetadata";
import { verifiedMetadata } from "../../../../domain/project/libraryTransfer";
import type { SessionUser } from "../../../context";
import { libraryWriteIdentity } from "../../../core/project/libraryWriteIdentity";
import { projectFileRoot } from "../../../core/project/projectFileRoot";
import { assertProjectMemoryWriteEnabled, assertProjectSpaceEnabled } from "../../../services/featureFlags";
import { saveLibraryUpload } from "../libraryUpload";
import { projectWriteFields } from "./writeTool";
import { resolveLibraryOperation, type LibraryUploadGuard } from "../libraryUploadOperation";

// Internal delivery boundary only. Neither the File nor authorization material is a tools/call argument.
type User = Readonly<SessionUser>;
type Delivery = Readonly<{
  tokenId: number;
  signal?: AbortSignal;
  // Must synchronously resolve the current project:write grant, including expiry and revocation.
  revalidateProjectWrite: () => { tokenId: number; user: User } | null;
}>;

const uploadIntent = z.strictObject({
  ...projectWriteFields,
  expectedProjectVersion: z.int().nonnegative(),
  materialStage: z.enum(libraryStages),
  occurredAt: z.iso.datetime(),
  fileName: z.string().min(1).max(200),
  fileSize: z.int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
type Intent = z.infer<typeof uploadIntent>;

function prepare(user: User, raw: Intent, delivery: Delivery) {
  const { id, role } = user;
  const tokenId = delivery?.tokenId;
  const revalidate: LibraryUploadGuard["revalidate"] = account => {
    assertProjectSpaceEnabled();
    assertProjectMemoryWriteEnabled();
    if (delivery?.signal?.aborted)
      throw new TRPCError({ code: "CLIENT_CLOSED_REQUEST", message: "传输已中断，请使用原操作查询结果" });
    const current = delivery?.revalidateProjectWrite?.();
    if (!Number.isSafeInteger(tokenId) || tokenId <= 0 || !current || current.tokenId !== tokenId ||
        current.user?.id !== id || current.user.role !== role || user.passwordChangeOnly ||
        current.user.passwordChangeOnly || (account && (account.mustChangePassword || account.role !== role)))
      throw new TRPCError({ code: "UNAUTHORIZED", message: "上传授权已失效" });
    return true;
  };
  revalidate();
  const parsed = uploadIntent.safeParse(raw);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "上传参数无效" });
  const input = parsed.data;
  const { projectId, expectedProjectVersion, materialStage, occurredAt, fileName, fileSize, sha256 } = input;
  if (!fileSize || fileSize > libraryFileLimit)
    throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "文件须非空且不超过50 MiB" });
  if (!verifiedMetadata({ originalFileName: fileName, fileSize, fileSha256: sha256 }))
    throw new TRPCError({ code: "BAD_REQUEST", message: "原文件名称或格式无效" });
  const guard: LibraryUploadGuard = {
    revalidate, sha256, fileSize,
    fingerprint: libraryWriteIdentity("upload", [
      tokenId, id, projectId, expectedProjectVersion, materialStage, occurredAt, fileName, fileSize, sha256,
    ]),
  };
  return { actor: { id, role }, input, guard };
}

type Saved = Pick<Awaited<ReturnType<typeof saveLibraryUpload>>, "item" | "projectVersion" | "duplicate">;
function saved(input: Intent, { item, projectVersion, duplicate }: Saved) {
  return {
    state: "saved" as const, projectId: input.projectId, operationId: input.operationId,
    sourceDocumentId: item.id, name: libraryDisplayName(item.title, item.originalFileName),
    size: item.fileSize, stage: libraryStage(item.materialStage), version: item.version, projectVersion, duplicate,
  };
}

function uploadError(error: unknown): never {
  // Even typed errors from a future transport can contain paths, credentials or internal causes.
  if (error instanceof TRPCError) {
    const { code } = error;
    switch (code) {
      case "NOT_FOUND":
      case "FORBIDDEN": throw new TRPCError({ code: "FORBIDDEN", message: "项目不可用或没有资料写入权限" });
      case "UNAUTHORIZED": throw new TRPCError({ code, message: "上传授权已失效，请重新认证" });
      case "BAD_REQUEST": throw new TRPCError({ code, message: "请核对文件名、阶段、原件及上传参数" });
      case "UNSUPPORTED_MEDIA_TYPE": throw new TRPCError({ code, message: "文件内容与格式不匹配" });
      case "PAYLOAD_TOO_LARGE": throw new TRPCError({ code, message: "文件为空、超出单文件限制或资料库容量不足" });
      case "PRECONDITION_FAILED": throw new TRPCError({ code, message: "上传功能不可用或存储空间不足" });
      case "CLIENT_CLOSED_REQUEST": throw new TRPCError({ code, message: "传输已中断，请使用原操作查询结果" });
      case "CONFLICT": throw new TRPCError({ code, message: "请核对原操作、资料名称和项目版本，勿重复创建" });
    }
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "无法确认资料保存结果，请核对原上传操作" });
}

export async function uploadProjectFile(user: User, raw: Intent, file: File, delivery: Delivery) {
  try {
    const { actor, input, guard } = prepare(user, raw, delivery);
    if (!(file instanceof File) || file.name !== input.fileName || file.size !== input.fileSize)
      throw new TRPCError({ code: "BAD_REQUEST", message: "交付的原件与上传声明不一致" });
    const form = new FormData();
    form.set("projectId", String(input.projectId));
    form.set("operationId", input.operationId);
    form.set("expectedProjectVersion", String(input.expectedProjectVersion));
    form.set("materialStage", input.materialStage);
    form.set("occurredAt", input.occurredAt);
    form.set("title", input.fileName);
    form.set("file", file);
    const result = await saveLibraryUpload(actor, form, projectFileRoot(), guard);
    guard.revalidate();
    return saved(input, result);
  } catch (error) {
    uploadError(error);
  }
}

export async function readProjectFileUpload(user: User, raw: Intent, delivery: Delivery) {
  try {
    const { actor, input, guard } = prepare(user, raw, delivery);
    const { projectId, operationId } = input;
    const result = await resolveLibraryOperation(actor, projectId, operationId, projectFileRoot(), guard);
    guard.revalidate();
    if (!result) return null;
    const { receipt, item, projectVersion } = result;
    if (receipt.state === "pending" || receipt.state === "failed")
      return { state: receipt.state, projectId, operationId };
    if (!item || receipt.state !== "saved")
      throw new TRPCError({ code: "CONFLICT", message: "未能核实原上传，请勿重新创建" });
    return saved(input, { item, projectVersion, duplicate: receipt.duplicate === true });
  } catch (error) {
    uploadError(error);
  }
}
