import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { riskImageLimits, type RiskImageInput, type RiskImageScope } from "../../../contracts/projectRiskImages";
import * as repo from "../../../db/repositories/project/riskImagesRepository";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";
import { inspectRiskImage } from "../../core/riskImageValidation";
import { storePrivateProjectImage, loadArchitectureImage, removeStagedArchitectureImage } from "../../core/projectArchitectureFiles";
import { assertProjectSpaceEnabled } from "../../services/featureFlags";
import { env } from "../../lib/env";

function authorize(store: repo.RiskImageStore, actor: ProjectActor, input: RiskImageScope, mode: "read" | "edit") {
  assertProjectSpaceEnabled();
  if (mode === "edit" && !env.featureProjectMemoryWrite)
    throw new TRPCError({ code: "FORBIDDEN", message: "项目写入功能当前未启用" });
  const access = requireRiskAccess(store.access, actor, input.riskId, mode);
  if (access.risk.projectId !== input.projectId) missing();
  return access;
}
function missing(): never { throw new TRPCError({ code: "NOT_FOUND", message: "图片不存在或无权访问" }); }
function conflict(message: string): never { throw new TRPCError({ code: "CONFLICT", message }); }
function result(row: repo.RiskImageRow, orphanPending = false) {
  return { image: { key: row.key, name: row.name, size: row.size, mimeType: row.mimeType },
    sha256: row.sha256, state: row.state, cleanupPending: orphanPending || (row.state === "deleted" && row.clearedAt === null) };
}
function pendingOrphan(store: repo.RiskImageStore, row: repo.RiskImageRow) {
  return store.fileIntents(row.id).some(file => file.storageKey !== row.storageKey && file.clearedAt === null);
}
export function listRiskImages(actor: ProjectActor, input: RiskImageScope) {
  return repo.riskImageTransaction(store => {
    authorize(store, actor, input, "read");
    const rows = store.list(input);
    return { images: rows.filter(row => row.state === "active").map(row => result(row).image),
      pending: rows.filter(row => (row.state !== "active" && (row.state !== "deleted" || row.clearedAt === null)) || pendingOrphan(store, row))
        .map(row => result(row, pendingOrphan(store, row))) };
  });
}
export function riskImageOperation(actor: ProjectActor, input: RiskImageInput) {
  return repo.riskImageTransaction(store => {
    authorize(store, actor, input, "read");
    const row = store.find(input);
    return row ? result(row, pendingOrphan(store, row)) : null;
  });
}
export async function readRiskImage(actor: ProjectActor, input: RiskImageInput) {
  const row = repo.riskImageTransaction(store => {
    authorize(store, actor, input, "read");
    const image = store.find(input);
    if (!image || image.state !== "active") missing();
    return image;
  });
  const bytes = await loadArchitectureImage(row);
  // Permission/association can change while filesystem I/O is pending.
  repo.riskImageTransaction(store => {
    authorize(store, actor, input, "read");
    if (store.find(input)?.state !== "active") missing();
  });
  return { ...result(row).image, bytes };
}
/** Remove only an explicitly identified retired file. A failed unlink leaves durable retry state. */
export async function cleanupRiskImage(actor: ProjectActor, input: RiskImageInput) {
  return cleanupImageFiles(actor, input, false);
}
function authorizeDeleted(store: repo.RiskImageStore, actor: ProjectActor, input: RiskImageScope) {
  assertProjectSpaceEnabled();
  if (!env.featureProjectMemoryWrite) throw new TRPCError({ code: "FORBIDDEN", message: "项目写入功能当前未启用" });
  requireRiskProject(store.access, actor, input.projectId, "manage");
  const risk = store.access.getRisk(input.riskId);
  if (!risk || risk.projectId !== input.projectId || !risk.deletedAt) missing();
}
async function cleanupImageFiles(actor: ProjectActor, input: RiskImageInput, deleted: boolean) {
  const { row, intents } = repo.riskImageTransaction(store => {
    if (deleted) authorizeDeleted(store, actor, input);
    else authorize(store, actor, input, "edit");
    const row = store.find(input);
    if (!row) missing();
    if (deleted && row.state !== "deleted") conflict("风险图片尚未停用");
    if (row.state === "uploading") conflict("图片仍在上传中");
    if (row.leaseUntil > Date.now()) conflict("上传仍在结束中，请稍后重试清理");
    // Capture intent keys in the same transaction; a concurrent retry must not add its new key to this cleanup.
    return { row, intents: store.fileIntents(row.id)
      .filter(file => row.state !== "active" || file.storageKey !== row.storageKey) };
  });
  for (const intent of intents) {
    // Re-check even a previously cleared intent: a process may have resumed after its lease expired.
    try {
      await removeStagedArchitectureImage(intent.storageKey);
    } catch (error) {
      // A previously cleared key can be written by a late process. Persist this
      // exact failed intent again so a refreshed cleanup queue cannot lose it.
      repo.riskImageTransaction(store => {
        store.markFile(intent.storageKey, null);
        const current = store.find(input)!;
        if (current.storageKey === intent.storageKey && (current.state === "deleted" || current.state === "failed"))
          store.update(current.id, { clearedAt: null });
      });
      throw error;
    }
    repo.riskImageTransaction(store => {
      if (intent.clearedAt === null) store.markFile(intent.storageKey, Date.now());
      const current = store.find(input)!;
      if (current.storageKey === intent.storageKey && current.clearedAt === null && (current.state === "deleted" || current.state === "failed"))
        store.update(row.id, { clearedAt: Date.now() });
    });
  }
  return repo.riskImageTransaction(store => {
    if (deleted) authorizeDeleted(store, actor, input);
    else authorize(store, actor, input, "read");
    const row = store.find(input)!;
    return result(row, pendingOrphan(store, row));
  });
}
export async function uploadRiskImage(actor: ProjectActor, input: RiskImageInput, file: File) {
  repo.riskImageTransaction(store => authorize(store, actor, input, "edit"));
  if (!file.size || file.size > riskImageLimits.fileBytes) throw Error("单张图片须大于0且不超过10MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const metadata = await inspectRiskImage(file, bytes);
  const prior = repo.riskImageTransaction(store => store.find(input));
  if (prior?.state === "uploading" && prior.leaseUntil <= Date.now()) await recoverRiskImage(actor, input);
  if (prior?.state === "failed") await cleanupRiskImage(actor, input);
  const reservation = repo.riskImageTransaction(store => {
    authorize(store, actor, input, "edit");
    const old = store.find(input);
    if (old) {
      if (old.uploadedBy !== actor.id || old.sha256 !== metadata.sha256 || old.name !== metadata.name || old.size !== metadata.size)
        conflict("同一上传编号不能用于不同图片");
      if (old.state === "active") return { row: old, existing: true };
      if (old.state === "deleted") conflict("图片已删除，请重新选择文件上传");
      if (old.state === "uploading") conflict("上传结果尚待核对，请稍后重试");
      if (old.clearedAt === null) conflict("上次上传文件待清理，请先重试清理");
    }
    const occupied = store.list(input).filter(row => row.state === "active" || row.state === "uploading");
    if (occupied.length >= riskImageLimits.perRisk) throw Error("每条风险最多10张图片");
    if (store.usage(input.projectId) + metadata.size > riskImageLimits.projectBytes)
      throw Error("项目风险图片总容量不能超过200MB");
    const values = { ...input, uploadedBy: actor.id, name: metadata.name, mimeType: metadata.mimeType,
      size: metadata.size, sha256: metadata.sha256, storageKey: `risk-images/${input.projectId}/${randomUUID()}${metadata.extension}`,
      state: "uploading" as const, leaseUntil: Date.now() + riskImageLimits.leaseMs, clearedAt: null, createdAt: Date.now() };
    const row = old ? store.update(old.id, values) : store.insert(values);
    store.trackFile(row);
    return { row, existing: false };
  });
  if (reservation.existing) return result(reservation.row);
  const row = reservation.row;
  try {
    await storePrivateProjectImage(row.storageKey, bytes);
    return repo.riskImageTransaction(store => {
      authorize(store, actor, input, "edit");
      const current = store.find(input)!;
      if (current.state !== "uploading" || current.storageKey !== row.storageKey) conflict("图片状态已变化");
      store.audit(actor.id, input.riskId, "image_upload", null, { key: input.key });
      return result(store.update(row.id, { state: "active", leaseUntil: 0 }));
    });
  } catch (error) {
    const reconciled = repo.riskImageTransaction(store => store.find(input));
    if (reconciled?.state === "active" && reconciled.storageKey === row.storageKey) {
      repo.riskImageTransaction(store => authorize(store, actor, input, "read"));
      return result(reconciled);
    }
    // Compensation is outside the failed DB transaction; failure remains visible and retryable.
    repo.riskImageTransaction(store => {
      store.markFile(row.storageKey, null);
      const current = store.find(input)!;
      if (current.storageKey === row.storageKey && current.state !== "active")
        store.update(row.id, { state: current.state === "deleted" ? "deleted" : "failed", leaseUntil: 0 });
    });
    try {
      await removeStagedArchitectureImage(row.storageKey);
      repo.riskImageTransaction(store => store.markFile(row.storageKey, Date.now()));
    } catch { /* exact orphan key remains persisted */ }
    try { await cleanupRiskImage(actor, input); } catch { /* persistent record is retained */ }
    throw error;
  }
}
/** Expired intents can be reconciled after a process restart without inventing a second association. */
export async function recoverRiskImage(actor: ProjectActor, input: RiskImageInput) {
  const row = repo.riskImageTransaction(store => {
    authorize(store, actor, input, "edit");
    const row = store.find(input);
    if (!row) missing();
    return row;
  });
  if (row.state !== "uploading" || row.leaseUntil > Date.now()) return result(row);
  let complete = false;
  try { await loadArchitectureImage(row); complete = true; } catch { /* missing/partial file */ }
  repo.riskImageTransaction(store => {
    authorize(store, actor, input, "edit");
    const current = store.find(input)!;
    if (current.state !== "uploading" || current.storageKey !== row.storageKey) return;
    if (complete) store.audit(actor.id, input.riskId, "image_upload", null, { key: input.key });
    store.update(row.id, { state: complete ? "active" : "failed", leaseUntil: 0 });
  });
  if (!complete) await cleanupRiskImage(actor, input);
  return riskImageOperation(actor, input)!;
}
export function abandonRiskImageUpload(actor: ProjectActor, input: RiskImageInput) {
  return retireRiskImage(actor, input, "failed");
}
export function deleteRiskImage(actor: ProjectActor, input: RiskImageInput) {
  return retireRiskImage(actor, input, "active");
}
async function retireRiskImage(actor: ProjectActor, input: RiskImageInput, expected: "failed" | "active") {
  repo.riskImageTransaction(store => {
    authorize(store, actor, input, "edit");
    const row = store.find(input);
    if (!row) missing();
    if (row.state === "deleted") return;
    // A retry can publish the same key while an old confirmation dialog is open.
    if (row.state !== expected) {
      conflict(expected === "failed" ? "上传状态已变化，不能放弃，请核对最新结果" : "图片尚未生效，请核对上传结果");
    }
    store.update(row.id, { state: "deleted" });
    store.audit(actor.id, input.riskId, "image_delete", { key: input.key, state: row.state }, null);
  });
  try { await cleanupRiskImage(actor, input); } catch { /* association is retired; report pending cleanup */ }
  return riskImageOperation(actor, input)!;
}

/** Parent deletion has a separate manage-only cleanup capability, never a new image access path. */
export async function cleanupDeletedRiskImages(actor: ProjectActor, input: RiskImageScope) {
  const rows = repo.riskImageTransaction(store => {
    authorizeDeleted(store, actor, input);
    return store.list(input);
  });
  let pending = 0;
  for (const row of rows) {
    try {
      const state = await cleanupImageFiles(actor, { ...input, key: row.key }, true);
      if (state.cleanupPending) pending++;
    } catch { pending++; /* leases/unlink failures remain represented by durable file intents */ }
  }
  return { cleanupPending: pending > 0, pendingImages: pending };
}
export function pendingDeletedRiskImages(actor: ProjectActor, projectId: number) {
  return repo.riskImageTransaction(store => {
    requireRiskProject(store.access, actor, projectId, "manage");
    return store.deletedRisks(projectId).flatMap(risk => {
      const pending = store.list({ projectId, riskId: risk.id }).filter(row =>
        row.clearedAt === null || pendingOrphan(store, row) || row.leaseUntil > Date.now());
      return pending.length ? [{ riskId: risk.id, code: risk.code, description: risk.description,
        pendingImages: pending.length }] : [];
    });
  });
}
