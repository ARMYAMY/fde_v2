import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { AppTransaction } from "../../queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import { riskImageLimits, type RiskImageInput, type RiskImageScope } from "../../../contracts/projectRiskImages";
import * as repo from "../../../db/repositories/project/riskImagesRepository";
import { requireRiskAccess } from "./riskAccess";
import { inspectRiskImage } from "../../core/riskImageValidation";
import { storePrivateProjectImage, loadArchitectureImage, removeStagedArchitectureImage } from "../../core/projectArchitectureFiles";
import { writeAudit } from "../../repositories/projectWriteRepository";
import { assertProjectSpaceEnabled } from "../../services/featureFlags";
import { env } from "../../lib/env";

function authorize(tx: AppTransaction, actor: ProjectActor, input: RiskImageScope, mode: "read" | "edit") {
  assertProjectSpaceEnabled();
  if (mode === "edit" && !env.featureProjectMemoryWrite)
    throw new TRPCError({ code: "FORBIDDEN", message: "项目写入功能当前未启用" });
  const access = requireRiskAccess(tx, actor, input.riskId, mode);
  if (access.risk.projectId !== input.projectId) missing();
  return access;
}
function missing(): never { throw new TRPCError({ code: "NOT_FOUND", message: "图片不存在或无权访问" }); }
function conflict(message: string): never { throw new TRPCError({ code: "CONFLICT", message }); }
function result(row: repo.RiskImageRow, orphanPending = false) {
  return { image: { key: row.key, name: row.name, size: row.size, mimeType: row.mimeType },
    state: row.state, cleanupPending: orphanPending || (row.state === "deleted" && row.clearedAt === null) };
}
function pendingOrphan(tx: AppTransaction, row: repo.RiskImageRow) {
  return repo.riskImageFileIntents(tx, row.id).some(file => file.storageKey !== row.storageKey && file.clearedAt === null);
}
export function listRiskImages(actor: ProjectActor, input: RiskImageScope) {
  return repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "read");
    const rows = repo.listRiskImageRows(tx, input);
    return { images: rows.filter(row => row.state === "active").map(row => result(row).image),
      pending: rows.filter(row => (row.state !== "active" && (row.state !== "deleted" || row.clearedAt === null)) || pendingOrphan(tx, row))
        .map(row => result(row, pendingOrphan(tx, row))) };
  });
}
export function riskImageOperation(actor: ProjectActor, input: RiskImageInput) {
  return repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "read");
    const row = repo.findRiskImage(tx, input);
    return row ? result(row, pendingOrphan(tx, row)) : null;
  });
}
export async function readRiskImage(actor: ProjectActor, input: RiskImageInput) {
  const row = repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "read");
    const image = repo.findRiskImage(tx, input);
    if (!image || image.state !== "active") missing();
    return image;
  });
  const bytes = await loadArchitectureImage(row);
  // Permission/association can change while filesystem I/O is pending.
  repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "read");
    if (repo.findRiskImage(tx, input)?.state !== "active") missing();
  });
  return { ...result(row).image, bytes };
}
/** Remove only an explicitly identified retired file. A failed unlink leaves durable retry state. */
export async function cleanupRiskImage(actor: ProjectActor, input: RiskImageInput) {
  const { row, intents } = repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "edit");
    const row = repo.findRiskImage(tx, input);
    if (!row) missing();
    if (row.state === "uploading") conflict("图片仍在上传中");
    if (row.leaseUntil > Date.now()) conflict("上传仍在结束中，请稍后重试清理");
    // Capture intent keys in the same transaction; a concurrent retry must not add its new key to this cleanup.
    return { row, intents: repo.riskImageFileIntents(tx, row.id)
      .filter(file => row.state !== "active" || file.storageKey !== row.storageKey) };
  });
  for (const intent of intents) {
    // Re-check even a previously cleared intent: a process may have resumed after its lease expired.
    await removeStagedArchitectureImage(intent.storageKey);
    repo.riskImageTransaction(tx => {
      repo.markRiskImageFile(tx, intent.storageKey, Date.now());
      const current = repo.findRiskImage(tx, input)!;
      if (current.storageKey === intent.storageKey && (current.state === "deleted" || current.state === "failed"))
        repo.updateRiskImage(tx, row.id, { clearedAt: Date.now() });
    });
  }
  return riskImageOperation(actor, input);
}
export async function uploadRiskImage(actor: ProjectActor, input: RiskImageInput, file: File) {
  repo.riskImageTransaction(tx => authorize(tx, actor, input, "edit"));
  if (!file.size || file.size > riskImageLimits.fileBytes) throw Error("单张图片须大于0且不超过10MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const metadata = await inspectRiskImage(file, bytes);
  const prior = repo.riskImageTransaction(tx => repo.findRiskImage(tx, input));
  if (prior?.state === "uploading" && prior.leaseUntil <= Date.now()) await recoverRiskImage(actor, input);
  if (prior?.state === "failed") await cleanupRiskImage(actor, input);
  const reservation = repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "edit");
    const old = repo.findRiskImage(tx, input);
    if (old) {
      if (old.uploadedBy !== actor.id || old.sha256 !== metadata.sha256 || old.name !== metadata.name || old.size !== metadata.size)
        conflict("同一上传编号不能用于不同图片");
      if (old.state === "active") return { row: old, existing: true };
      if (old.state === "deleted") conflict("图片已删除，请重新选择文件上传");
      if (old.state === "uploading") conflict("上传结果尚待核对，请稍后重试");
      if (old.clearedAt === null) conflict("上次上传文件待清理，请先重试清理");
    }
    const occupied = repo.listRiskImageRows(tx, input).filter(row => row.state === "active" || row.state === "uploading");
    if (occupied.length >= riskImageLimits.perRisk) throw Error("每条风险最多10张图片");
    if (repo.riskImageUsage(tx, input.projectId) + metadata.size > riskImageLimits.projectBytes)
      throw Error("项目风险图片总容量不能超过200MB");
    const values = { ...input, uploadedBy: actor.id, name: metadata.name, mimeType: metadata.mimeType,
      size: metadata.size, sha256: metadata.sha256, storageKey: `risk-images/${input.projectId}/${randomUUID()}${metadata.extension}`,
      state: "uploading" as const, leaseUntil: Date.now() + riskImageLimits.leaseMs, clearedAt: null, createdAt: Date.now() };
    const row = old ? repo.updateRiskImage(tx, old.id, values) : repo.insertRiskImage(tx, values);
    repo.trackRiskImageFile(tx, row);
    return { row, existing: false };
  });
  if (reservation.existing) return result(reservation.row);
  const row = reservation.row;
  try {
    await storePrivateProjectImage(row.storageKey, bytes);
    return repo.riskImageTransaction(tx => {
      authorize(tx, actor, input, "edit");
      const current = repo.findRiskImage(tx, input)!;
      if (current.state !== "uploading" || current.storageKey !== row.storageKey) conflict("图片状态已变化");
      writeAudit(tx, actor.id, "project_risk", input.riskId, "image_upload", null, { key: input.key });
      return result(repo.updateRiskImage(tx, row.id, { state: "active", leaseUntil: 0 }));
    });
  } catch (error) {
    const reconciled = repo.riskImageTransaction(tx => repo.findRiskImage(tx, input));
    if (reconciled?.state === "active" && reconciled.storageKey === row.storageKey) {
      repo.riskImageTransaction(tx => authorize(tx, actor, input, "read"));
      return result(reconciled);
    }
    // Compensation is outside the failed DB transaction; failure remains visible and retryable.
    repo.riskImageTransaction(tx => {
      repo.markRiskImageFile(tx, row.storageKey, null);
      const current = repo.findRiskImage(tx, input)!;
      if (current.storageKey === row.storageKey && current.state !== "active")
        repo.updateRiskImage(tx, row.id, { state: current.state === "deleted" ? "deleted" : "failed", leaseUntil: 0 });
    });
    try {
      await removeStagedArchitectureImage(row.storageKey);
      repo.riskImageTransaction(tx => repo.markRiskImageFile(tx, row.storageKey, Date.now()));
    } catch { /* exact orphan key remains persisted */ }
    try { await cleanupRiskImage(actor, input); } catch { /* persistent record is retained */ }
    throw error;
  }
}
/** Expired intents can be reconciled after a process restart without inventing a second association. */
export async function recoverRiskImage(actor: ProjectActor, input: RiskImageInput) {
  const row = repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "edit");
    const row = repo.findRiskImage(tx, input);
    if (!row) missing();
    return row;
  });
  if (row.state !== "uploading" || row.leaseUntil > Date.now()) return result(row);
  let complete = false;
  try { await loadArchitectureImage(row); complete = true; } catch { /* missing/partial file */ }
  repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "edit");
    const current = repo.findRiskImage(tx, input)!;
    if (current.state !== "uploading" || current.storageKey !== row.storageKey) return;
    if (complete) writeAudit(tx, actor.id, "project_risk", input.riskId, "image_upload", null, { key: input.key });
    repo.updateRiskImage(tx, row.id, { state: complete ? "active" : "failed", leaseUntil: 0 });
  });
  if (!complete) await cleanupRiskImage(actor, input);
  return riskImageOperation(actor, input)!;
}
export async function deleteRiskImage(actor: ProjectActor, input: RiskImageInput) {
  repo.riskImageTransaction(tx => {
    authorize(tx, actor, input, "edit");
    const row = repo.findRiskImage(tx, input);
    if (!row) missing();
    if (row.state === "uploading") conflict("图片正在上传，请等待结果后删除");
    if (row.state !== "deleted") {
      repo.updateRiskImage(tx, row.id, { state: "deleted" });
      writeAudit(tx, actor.id, "project_risk", input.riskId, "image_delete", { key: input.key }, null);
    }
  });
  try { await cleanupRiskImage(actor, input); } catch { /* association is retired; report pending cleanup */ }
  return riskImageOperation(actor, input)!;
}
