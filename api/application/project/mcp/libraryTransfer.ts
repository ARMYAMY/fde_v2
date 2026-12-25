import { TRPCError } from "@trpc/server";
import {
  downloadProjectFileInput, pickupProjectFileInput,
  type DownloadGrant, type DownloadInput, type PickupInput,
} from "@contracts/projectMcpDownload";
import { findLibraryOriginal } from "@db/repositories/project/libraryDownload";
import {
  recordTransferAudit, type TransferAudit, type TransferEnd,
} from "@db/repositories/project/libraryTransferAudit";
import { isLibrarySourceActive } from "../../../../domain/project/libraryAvailability";
import { sameOriginal, verifiedMetadata, type OriginalBinding } from "../../../../domain/project/libraryTransfer";
import type { SessionUser } from "../../../context";
import { isLibraryOriginalKey } from "../../../core/project/cleanLibraryOriginal";
import { createTransferTickets } from "../../../core/project/libraryTransferTickets";
import { projectFileRoot } from "../../../core/project/projectFileRoot";
import { assertProjectSpaceEnabled } from "../../../services/featureFlags";
import { requireProjectAccess } from "../../../services/projectMemoryAccess";
import { downloadLibraryOriginal } from "../libraryDownload";

// Structural contract for the public registry and the separate HTTPS endpoint.
// The revalidator must resolve the same token and user with current project:read.
export type DownloadContext = Readonly<{
  tokenId: number;
  operationId: number;
  revalidateProjectRead: () => Readonly<SessionUser>;
}>;
type User = Readonly<SessionUser>;
type PickupFile = Readonly<{
  bytes: Uint8Array;
  fileName: string;
  fileSize: number;
  sha256: string;
  version: number;
  finish: (outcome: TransferEnd) => void;
}>;

const tickets = createTransferTickets();
const unavailable = () => new TRPCError({ code: "FORBIDDEN", message: "原件不可用或无权访问" });
const changed = () => new TRPCError({ code: "CONFLICT", message: "原件或授权信息已变化，请核对后重新申请" });
const busy = () => new TRPCError({ code: "TOO_MANY_REQUESTS", message: "下载请求过多，请稍后重新申请" });

function safeError(error: unknown) {
  if (error instanceof TRPCError) {
    switch (error.code) {
      case "NOT_FOUND":
      case "BAD_REQUEST":
      case "FORBIDDEN": return unavailable();
      case "UNAUTHORIZED": return new TRPCError({ code: "UNAUTHORIZED", message: "请重新认证" });
      case "CONFLICT": return changed();
      case "TOO_MANY_REQUESTS": return busy();
      case "PRECONDITION_FAILED": return new TRPCError({ code: error.code, message: "项目空间功能当前未启用" });
      case "CLIENT_CLOSED_REQUEST": return new TRPCError({ code: error.code, message: "下载已取消" });
      case "SERVICE_UNAVAILABLE": return new TRPCError({ code: error.code, message: "原件下载暂不可用" });
    }
  }
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "原件下载暂不可用" });
}

function currentActor(user: User, ctx: DownloadContext, signal?: AbortSignal) {
  if (signal?.aborted) throw new TRPCError({ code: "CLIENT_CLOSED_REQUEST", message: "下载已取消" });
  if (!ctx || !Number.isSafeInteger(ctx.tokenId) || ctx.tokenId <= 0 ||
      !Number.isSafeInteger(ctx.operationId) || ctx.operationId <= 0 ||
      typeof ctx.revalidateProjectRead !== "function") throw unavailable();
  const fresh = ctx.revalidateProjectRead();
  if (!fresh || fresh.id !== user.id || !Number.isSafeInteger(fresh.id) || fresh.id <= 0) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "请重新认证" });
  }
  assertProjectSpaceEnabled();
  return { id: fresh.id, role: fresh.role };
}

async function snapshot(user: User, input: DownloadInput, ctx: DownloadContext,
  signal?: AbortSignal): Promise<OriginalBinding> {
  const actor = currentActor(user, ctx, signal);
  const access = await requireProjectAccess(actor, input.projectId, "read");
  // Do not inherit a workbench-only single-file grant.
  if (!access.canReadRaw) throw unavailable();
  const file = findLibraryOriginal(input.sourceDocumentId);
  if (!file || file.projectId !== input.projectId || !isLibrarySourceActive(file) ||
      !file.storageKey || !isLibraryOriginalKey(file.storageKey) ||
      !file.storageKey.startsWith(input.projectId + "/")) throw unavailable();
  const metadata = verifiedMetadata(file);
  if (!metadata || !Number.isSafeInteger(file.version) || file.version < 0) throw changed();
  return {
    projectId: file.projectId, sourceDocumentId: file.id, version: file.version,
    membershipId: access.membership?.id ?? null, projectVersion: access.project.version,
    storageKey: file.storageKey, ...metadata,
  };
}

function auditRef(userId: number, original: OriginalBinding, requestOperationId: number,
  operationId: number): TransferAudit {
  return { userId, projectId: original.projectId, sourceDocumentId: original.sourceDocumentId,
    version: original.version, requestOperationId, operationId };
}

// Mandatory issue/preparation receipts fail closed. A late receipt must never
// expose raw exceptions or prevent the slot from being returned.
function settle(ref: TransferAudit, phase: TransferEnd | "denied", reason?: string) {
  try {
    recordTransferAudit(ref, phase, reason);
  } catch {
    console.error("project_mcp_download_audit_failed", { operationId: ref.operationId, phase });
  }
}

export async function requestLibraryDownload(user: User, input: DownloadInput,
  ctx: DownloadContext): Promise<DownloadGrant> {
  const parsed = downloadProjectFileInput.safeParse(input);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "资料下载参数无效" });
  try {
    const original = await snapshot(user, parsed.data, ctx);
    const { id: userId } = currentActor(user, ctx);
    const { tokenId, operationId } = ctx;
    const issued = tickets.issue({ original, userId, tokenId, requestOperationId: operationId });
    if (!issued) throw busy();
    try {
      recordTransferAudit(auditRef(userId, original, operationId, operationId), "issued");
    } catch (error) {
      issued.revoke();
      throw error;
    }
    const { fileName, fileSize, fileSha256, version } = original;
    return { status: "issued", ...parsed.data, fileName, fileSize, sha256: fileSha256.toLowerCase(), version,
      ticket: issued.ticket, expiresAt: issued.expiresAt };
  } catch (error) {
    throw safeError(error);
  }
}

export async function redeemLibraryDownload(user: User, input: PickupInput, ctx: DownloadContext,
  signal: AbortSignal): Promise<PickupFile> {
  const parsed = pickupProjectFileInput.safeParse(input);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "取件参数无效" });
  let ref: TransferAudit | undefined;
  let release: (() => void) | null = null;
  try {
    const { id: userId } = currentActor(user, ctx);
    const claim = tickets.take(parsed.data.ticket, { userId, tokenId: ctx.tokenId });
    if (!claim) throw unavailable();
    const { original, requestOperationId } = claim;
    const receipt = auditRef(userId, original, requestOperationId, ctx.operationId);
    ref = receipt;
    release = tickets.acquire(userId);
    if (!release) throw busy();
    const { fileSize, fileName, version, fileSha256, projectId, storageKey } = original;
    const sha256 = fileSha256.toLowerCase();
    const verify = async () => {
      const current = await snapshot(user, original, ctx, signal);
      if (!sameOriginal(original, current)) throw changed();
    };
    await verify();
    // Wait for real file I/O to settle on abort. Racing it against cancellation
    // would release capacity while a full-size read was still in flight.
    const result = await downloadLibraryOriginal(original.sourceDocumentId, projectFileRoot(),
      async () => currentActor(user, ctx, signal), { projectId, storageKey, fileSize, fileSha256 });
    await verify();
    currentActor(user, ctx, signal);
    if (result.bytes.length !== fileSize || result.sha256 !== sha256 || result.name !== fileName) throw changed();
    recordTransferAudit(receipt, "prepared");
    return {
      bytes: result.bytes, fileName, fileSize, sha256, version,
      finish(outcome) {
        if (!release) return;
        release();
        release = null;
        settle(receipt, outcome);
      },
    };
  } catch (error) {
    release?.();
    const failure = safeError(error);
    if (ref) {
      const denied = failure.code === "FORBIDDEN" || failure.code === "UNAUTHORIZED";
      const phase = signal.aborted ? "cancelled" : denied ? "denied" : "failed";
      settle(ref, phase, failure.code);
    }
    throw failure;
  }
}
