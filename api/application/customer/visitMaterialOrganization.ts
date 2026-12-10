/** #209, adapted from Leoooolily's fa08230e material-organization use case. */
import { TRPCError } from "@trpc/server";
import type { OrganizeVisitMaterialInput, VisitMaterialReference, VisitMaterialStatus, VisitMaterialVisit } from "@contracts/visitMaterialOrganization";
import {
  findMaterialRequest, getVisitMaterialRunForTask, hasVisitMaterialOrganizationSchema,
  insertVisitMaterialRun, latestVisitMaterialRun, listRegisteredVisitMaterials, listVisitMaterialRuns,
  readRegisteredVisitMaterial, readVisitMaterialAccess, readVisitMaterialTaskAccess, retryVisitMaterialRun, withVisitMaterialTransaction,
} from "@db/repositories/customer/visitMaterialRuns";
import type { AppTransaction } from "../../queries/connection";
import { canWriteCustomerGroupIn, type CustomerActor } from "../../services/customerPolicy";
import { assertVisitAiAnalysisEnabled } from "../../services/featureFlags";
import { canReadRawDataFor, canReviewVisitFor } from "../../services/visitAccessPolicy";
import { getVisitAnalysisHistory } from "./visitAnalysisHistory";
import { hasVisitAnalysisHistoryTable } from "@db/repositories/customer/visitAnalysisHistory";

function requireSchema() {
  if (!hasVisitMaterialOrganizationSchema() || !hasVisitAnalysisHistoryTable()) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "当前数据库需升级后才能继续整理，请联系管理员" });
  }
}

export function materialOrganizationAvailability(actor: CustomerActor, ref: VisitMaterialVisit) {
  return withVisitMaterialTransaction(tx => {
    access(tx, actor, ref);
    return { available: hasVisitMaterialOrganizationSchema() && hasVisitAnalysisHistoryTable() };
  });
}

function access(tx: AppTransaction, actor: CustomerActor, ref: VisitMaterialVisit) {
  const { visit, assignments } = readVisitMaterialAccess(tx, ref.visitId);
  if (!visit || visit.source === "deleted" || visit.customerGroupId !== ref.customerGroupId) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该客户下没有这条拜访记录" });
  }
  if (!canReadRawDataFor(actor, { creatorUserId: visit.creatorUserId, assignedUserIds: assignments.map(row => row.userId) })) {
    throw new TRPCError({ code: "FORBIDDEN", message: "无权查看或处理该拜访的原始资料" });
  }
  return {
    canOrganize: canWriteCustomerGroupIn(actor, ref.customerGroupId, tx),
    canReview: canReviewVisitFor(actor, {
      creatorUserId: visit.creatorUserId,
      projectManagerUserIds: assignments.filter(row => row.role === "project_manager").map(row => row.userId),
    }),
  };
}

function status(run: ReturnType<typeof latestVisitMaterialRun>) {
  const state: VisitMaterialStatus = !run ? "pending" : run.status === "done" ? "done"
    : run.status === "failed" ? "failed" : "organizing";
  return {
    status: state, taskId: run?.taskId ?? null, taskVersion: run?.taskVersion ?? null,
    progress: run?.progress ?? 0, resultId: run?.resultId ?? null,
  };
}

export function listMaterialBatches(actor: CustomerActor, ref: VisitMaterialVisit) {
  return withVisitMaterialTransaction(tx => {
    const permissions = access(tx, actor, ref);
    requireSchema();
    const runs = listVisitMaterialRuns(tx, ref.visitId).filter(run => run.customerGroupId === ref.customerGroupId);
    const rows = listRegisteredVisitMaterials(tx, ref.visitId);
    const batches = new Map<number, { batchId: number; versions: (typeof rows[number] & ReturnType<typeof status>)[] }>();
    for (const row of rows) {
      let batch = batches.get(row.batchId);
      if (!batch) {
        batch = { batchId: row.batchId, versions: [] };
        batches.set(row.batchId, batch);
      }
      batch.versions.push({ ...row, ...status(runs.find(run => run.batchId === row.batchId && run.version === row.version)) });
    }
    return { ...permissions, batches: [...batches.values()].sort((left, right) => left.batchId - right.batchId) };
  });
}

export function getMaterialBatch(actor: CustomerActor, ref: VisitMaterialReference) {
  return withVisitMaterialTransaction(tx => {
    const permissions = access(tx, actor, ref);
    requireSchema();
    const material = readRegisteredVisitMaterial(tx, ref);
    if (!material) throw new TRPCError({ code: "NOT_FOUND", message: "未找到该批次登记的材料版本" });
    return { ...ref, ...material, ...permissions, ...status(latestVisitMaterialRun(tx, ref)) };
  });
}

export function organizeMaterialBatch(actor: CustomerActor, ref: OrganizeVisitMaterialInput) {
  return withVisitMaterialTransaction(tx => {
    if (!access(tx, actor, ref).canOrganize) {
      throw new TRPCError({ code: "FORBIDDEN", message: "只有该客户的维护成员可以整理拜访资料" });
    }
    requireSchema();
    assertVisitAiAnalysisEnabled();
    if (!readRegisteredVisitMaterial(tx, ref)?.content.trim()) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该批次缺少已登记的原文，无法整理" });
    }
    const prior = findMaterialRequest(tx, actor.id, ref.requestId);
    if (prior && (prior.customerGroupId !== ref.customerGroupId || prior.visitId !== ref.visitId || prior.batchId !== ref.batchId || prior.version !== ref.version)) {
      throw new TRPCError({ code: "CONFLICT", message: "该请求已用于另一份材料，请刷新后重试" });
    }
    const run = latestVisitMaterialRun(tx, ref);
    if (run) {
      if (run.status !== "failed") {
        return { taskId: run.taskId, taskVersion: run.taskVersion, done: run.status === "done", enqueue: run.status === "pending" };
      }
      if (ref.expectedTaskVersion !== run.taskVersion) {
        throw new TRPCError({ code: "CONFLICT", message: "整理任务已变化，请刷新后再重试" });
      }
      const retried = retryVisitMaterialRun(tx, run.taskId, run.taskVersion, actor.id);
      if (!retried) throw new TRPCError({ code: "CONFLICT", message: "整理任务已变化，请刷新后再重试" });
      return { ...retried, done: false, enqueue: true };
    }
    if (prior || ref.expectedTaskVersion !== undefined) {
      throw new TRPCError({ code: "CONFLICT", message: "整理任务引用已变化，请刷新后重试" });
    }
    return { ...insertVisitMaterialRun(tx, ref, actor.id), done: false, enqueue: true };
  });
}

export function assertCanOrganizeVisitMaterials(actor: CustomerActor, visitId: number) {
  withVisitMaterialTransaction(tx => {
    const groupId = readVisitMaterialAccess(tx, visitId).visit?.customerGroupId;
    if (groupId == null || !access(tx, actor, { customerGroupId: groupId, visitId }).canOrganize) {
      throw new TRPCError({ code: "FORBIDDEN", message: "发起人已无权整理该拜访资料" });
    }
  });
}

export function assertCanOrganizeVisitMaterialIn(tx: AppTransaction, actor: CustomerActor, ref: VisitMaterialReference) {
  if (!access(tx, actor, ref).canOrganize) {
    throw new TRPCError({ code: "FORBIDDEN", message: "发起人已无权整理该拜访资料" });
  }
  requireSchema();
  const material = readRegisteredVisitMaterial(tx, ref);
  if (!material?.content.trim()) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该批次缺少已登记的原文，无法整理" });
  }
  return material;
}

export function assertCanReadMaterialRun(actor: CustomerActor, taskId: number) {
  const ref = getVisitMaterialRunForTask(taskId);
  const task = ref ?? readVisitMaterialTaskAccess(taskId);
  if (task?.customerGroupId != null && task.visitId != null) {
    withVisitMaterialTransaction(tx => { access(tx, actor, { customerGroupId: task.customerGroupId!, visitId: task.visitId! }); });
  }
}

export async function getMaterialResult(actor: CustomerActor, ref: VisitMaterialReference & { summaryId: number }) {
  const material = getMaterialBatch(actor, ref);
  if (material.status !== "done" || material.resultId !== ref.summaryId) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该材料版本下没有这份整理结果" });
  }
  const result = await getVisitAnalysisHistory(actor, ref.visitId, ref.summaryId);
  if (result.customerGroupId !== ref.customerGroupId || result.materialVersion !== ref.version) {
    throw new TRPCError({ code: "NOT_FOUND", message: "整理结果与选定材料不匹配" });
  }
  return { ...result, batchId: ref.batchId, taskId: material.taskId, canReview: material.canReview };
}
