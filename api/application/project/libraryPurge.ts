import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type {
  CleanupRetry,
  PurgePreview,
  PurgeResult,
  PurgeSubmit,
  PurgeTarget,
} from "../../../contracts/projectLibraryPurge";
import {
  libraryPurgeTransaction,
  type PurgeOriginal,
  type PurgeReceipt,
  type PurgeStore,
} from "../../../db/repositories/project/libraryPurge";
import type { ProjectActor } from "../../../domain/project/access";
import { libraryDisplayName } from "../../../domain/project/libraryMetadata";
import {
  cleanLibraryOriginal,
  isLibraryOriginalKey,
} from "../../core/project/cleanLibraryOriginal";
import { projectFileRoot } from "../../core/project/projectFileRoot";
import { env } from "../../lib/env";
import { requireRiskProject } from "./riskAccess";

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}
function batchKey(input: Pick<PurgeTarget, "kind" | "id">) {
  return `library-recycle:${input.kind}:${input.id}`;
}

function authorize(
  store: PurgeStore,
  actor: ProjectActor,
  input: { projectId: number; id?: string }
) {
  const access = requireRiskProject(
    store.access,
    actor,
    input.projectId,
    "manage"
  );
  if (input.id?.startsWith("github:") && !env.featureProjectGithubSync)
    throw new TRPCError({ code: "NOT_FOUND", message: "仓库绑定不可用" });
  return access;
}

function inspect(store: PurgeStore, input: PurgeTarget) {
  const latest = store.latest(batchKey(input));
  if (
    latest?.actionType !== "library.recycled" ||
    latest.metadataJson?.version !== input.expectedVersion
  )
    conflict("对象不在回收站或版本已改变，请刷新后核对");
  let name: string,
    effect: PurgePreview["effect"] = "remove-record",
    reason = "";
  let original: PurgeOriginal | null = null;
  let references: unknown = null;
  if (input.kind === "file") {
    const file = store.file(Number(input.id));
    if (!file?.archivedAt || file.version !== input.expectedVersion)
      conflict("资料状态已改变");
    name = libraryDisplayName(file.title, file.originalFileName);
    if (store.referenced(file.id)) {
      effect = "blocked";
      reason =
        "资料仍被提取记录、整理历史、证据或版本等记录引用，保留在回收站，可恢复。";
    } else if (file.storageKey) {
      original = {
        storageKey: file.storageKey,
        fileSize: file.fileSize,
        fileSha256: file.fileSha256,
      };
      const owners = store.owners(file.storageKey, file.id);
      references = owners;
      if (owners.length) {
        effect = "keep-shared";
        reason = "其他资料仍使用此原件，将保留共享文件。";
      } else if (
        !isLibraryOriginalKey(file.storageKey) ||
        !file.storageKey.startsWith(String(input.projectId) + "/")
      ) {
        effect = "blocked";
        reason = "无法确认原件属于本项目，请先核对存储关联。";
      } else {
        effect = "clean-original";
        reason = "将清理服务器原文件。";
      }
    } else if (
      file.originalFileName !== null ||
      file.fileSize !== null ||
      file.fileSha256 !== null ||
      file.sourceType === "file" ||
      file.sourceType === "upload"
    ) {
      effect = "blocked";
      reason = "原件登记不完整，无法确认实际清理范围。";
    } else {
      reason = "这条资料没有登记原文件。";
    }
  } else {
    const repo = store.repository(input.id);
    if (!repo || repo.version !== input.expectedVersion)
      conflict("仓库状态已改变");
    name = repo.name;
    references = input.id.startsWith("github:")
      ? store.history(Number(input.id.slice(7)))
      : null;
    reason = "将移除项目内仓库记录。远端仓库、代码及既有历史关联保留。";
  }
  const confirmationToken = createHash("sha256")
    .update(
      JSON.stringify([
        input.projectId,
        input.kind,
        input.id,
        input.expectedVersion,
        latest.id,
        name,
        effect,
        original,
        references,
      ])
    )
    .digest("hex");
  const preview: PurgePreview = {
    kind: input.kind,
    id: input.id,
    expectedVersion: input.expectedVersion,
    name,
    effect,
    reason,
    confirmationToken,
  };
  return { preview, original };
}

function result(data: PurgeReceipt): PurgeResult {
  const { kind, id, name, operationId, cleanup } = data;
  const publicResult: PurgeResult = { kind, id, name, operationId, cleanup };
  if (cleanup === "pending" && data.lastFailedAt && !data.lease)
    publicResult.lastAttemptFailed = true;
  return publicResult;
}

export function previewLibraryPurge(actor: ProjectActor, input: PurgeTarget) {
  return libraryPurgeTransaction(input.projectId, false, store => {
    authorize(store, actor, input);
    return inspect(store, input).preview;
  });
}

export async function purgeLibraryEntry(
  actor: ProjectActor,
  input: PurgeSubmit
): Promise<PurgeResult> {
  const saved = libraryPurgeTransaction(input.projectId, true, store => {
    const { project } = authorize(store, actor, input);
    const prior = store.lookup(input);
    if (prior) {
      const p = prior.data;
      if (
        prior.actorId !== actor.id ||
        p.kind !== input.kind ||
        p.id !== input.id ||
        p.expectedVersion !== input.expectedVersion ||
        p.confirmationToken !== input.confirmationToken
      )
        conflict("原操作与本次确认不一致，请重新核对");
      return result(p);
    }
    const { preview, original } = inspect(store, input);
    if (preview.effect === "blocked") conflict(preview.reason);
    if (preview.confirmationToken !== input.confirmationToken)
      conflict("资料、引用或仓库状态已改变，请重新确认");
    if (input.kind === "file") store.removeFile(Number(input.id));
    else store.removeRepository(input.id);
    const cleanup =
      preview.effect === "clean-original"
        ? "pending"
        : preview.effect === "keep-shared"
          ? "retained"
          : "none";
    const receipt: PurgeReceipt = {
      id: input.id,
      kind: input.kind,
      name: preview.name,
      operationId: input.operationId,
      cleanup,
      expectedVersion: input.expectedVersion,
      confirmationToken: preview.confirmationToken,
      original: cleanup === "pending" ? original : null,
      lease: null,
      cleanupAttempts: 0,
      lastFailedAt: null,
    };
    store.record({
      project,
      actorId: actor.id,
      entityType: input.kind === "file" ? "source_document" : "project",
      entityId: input.kind === "file" ? Number(input.id) : project.id,
      action: "library.purged",
      eventType: "library_recycle",
      title: `彻底删除：${preview.name}`,
      batchKey: batchKey(input),
      uniqueKey: store.receiptKey(input),
      metadata: receipt,
      beforeJson: { recycled: true, version: input.expectedVersion },
      afterJson: { removed: true, cleanup },
    });
    return result(receipt);
  });
  return saved.cleanup === "pending"
    ? retryLibraryCleanup(actor, input)
    : saved;
}

export function listPendingLibraryPurges(
  actor: ProjectActor,
  input: { projectId: number }
) {
  return libraryPurgeTransaction(input.projectId, false, store => {
    authorize(store, actor, input);
    return store.pending().map(result);
  });
}

// Lease acquisition and completion use independent IMMEDIATE transactions. A crashed
// worker leaves a durable, retryable intent. Repeated unlink of an absent original
// is safe because normal writers exclusively create new keys on every upload attempt.
export async function retryLibraryCleanup(
  actor: ProjectActor,
  input: CleanupRetry
): Promise<PurgeResult> {
  const token = randomUUID();
  const saved = libraryPurgeTransaction(input.projectId, true, store => {
    authorize(store, actor, input);
    const found = store.lookup(input);
    if (!found || found.data.kind !== input.kind || found.data.id !== input.id)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "没有此操作的清理记录",
      });
    const data = found.data;
    if (
      data.cleanup !== "pending" ||
      !data.original ||
      (data.lease && data.lease.until > Date.now())
    )
      return data;
    if (store.owners(data.original.storageKey, -1).length) {
      data.cleanup = "retained";
      data.original = null;
      data.lease = null;
    } else {
      data.cleanupAttempts += 1;
      data.lease = { token, until: Date.now() + 120_000 };
    }
    store.saveReceipt(store.receiptKey(input), data);
    return data;
  });
  if (!saved.original || saved.lease?.token !== token) return result(saved);
  let cleaned = false;
  try {
    await cleanLibraryOriginal(projectFileRoot(), saved.original);
    cleaned = true;
  } catch {
    // Preserve pending metadata; paths and filesystem errors are not returned to clients.
  }
  return libraryPurgeTransaction(input.projectId, true, store => {
    const data = store.lookup(input)!.data;
    if (data.lease?.token === token) {
      data.lease = null;
      if (cleaned) {
        data.cleanup = "cleaned";
        data.original = null;
      } else {
        data.lastFailedAt = new Date().toISOString();
      }
      store.saveReceipt(store.receiptKey(input), data);
    }
    return result(data);
  });
}
