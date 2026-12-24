/** #209, adapted from Leoooolily's fa08230e material-organization use case. */
import { TRPCError } from "@trpc/server";
import { assertUnmaskedContactWrite } from "./contactPrivacyProjection";
import type { AppendVisitMaterialsInput, OrganizeVisitMaterialInput, ReviewMaterialResultInput, VisitMaterialReference, VisitMaterialResultReference, VisitMaterialStatus, VisitMaterialVisit } from "@contracts/visitMaterialOrganization";
import { VisitSummarySchema } from "@contracts/visitAnalysis";
import {
  findMaterialRequest, getVisitMaterialRunForTask, hasVisitMaterialOrganizationSchema,
  insertVisitMaterialRun, latestVisitMaterialRun, listRegisteredVisitMaterials, listVisitMaterialRuns,
  readFixedVisitMaterialRun, readRegisteredVisitMaterial, readVisitMaterialAccess, readVisitMaterialReview,
  readVisitMaterialTaskAccess, retryVisitMaterialRun, updateVisitMaterialReview, withVisitMaterialTransaction,
} from "@db/repositories/customer/visitMaterialRuns";
import type { AppTransaction } from "../../queries/connection";
import { canWriteCustomerGroupIn, type CustomerActor } from "../../services/customerPolicy";
import { assertVisitAiAnalysisEnabled } from "../../services/featureFlags";
import { canReadRawDataFor, canReviewVisitFor } from "../../services/visitAccessPolicy";
import { hasVisitAnalysisHistoryTable, readVisitAnalysisSnapshotIn } from "@db/repositories/customer/visitAnalysisHistory";
import { findVisitMaterialSubmission, insertAppendedVisitMaterials } from "@db/repositories/customer/visitMaterials";
import { materialReviewToken, materialSubmissionHash } from "../../core/customer/materialIdentity";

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
    visit: {
      id: visit.id, slug: visit.slug, name: visit.name, customerGroupId: ref.customerGroupId,
      industry: visit.industry, visitNumber: visit.visitNumber, visitAt: visit.visitAt, visitPurpose: visit.visitPurpose,
    },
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

export function appendVisitMaterials(actor: CustomerActor, input: AppendVisitMaterialsInput) {
  const requestHash = materialSubmissionHash(input);
  return withVisitMaterialTransaction(tx => {
    if (!access(tx, actor, input).canOrganize) {
      throw new TRPCError({ code: "FORBIDDEN", message: "只有该客户的维护成员可以补录拜访资料" });
    }
    requireSchema();
    const prior = findVisitMaterialSubmission(tx, input.visitId, input.submissionId);
    if (prior) {
      if (prior.requestHash !== requestHash) {
        throw new TRPCError({ code: "CONFLICT", message: "该次资料提交已使用，请核对原记录或重新发起补录" });
      }
      if (prior.version == null) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "已登记资料的版本引用不完整，请联系管理员" });
      }
      return { customerGroupId: input.customerGroupId, visitId: input.visitId, batchId: prior.batchId, version: prior.version };
    }
    return { customerGroupId: input.customerGroupId, visitId: input.visitId, ...insertAppendedVisitMaterials(tx, input, requestHash, actor.id) };
  });
}

export function readMaterialResultIn(tx: AppTransaction, actor: CustomerActor, ref: VisitMaterialResultReference) {
  const permissions = access(tx, actor, ref);
  requireSchema();
  const run = readFixedVisitMaterialRun(tx, ref);
  const history = readVisitAnalysisSnapshotIn(tx, ref.visitId, ref.summaryId);
  const review = readVisitMaterialReview(tx, ref.visitId, ref.summaryId);
  if (!run || run.status !== "done" || run.resultId !== ref.summaryId || !history || !review ||
      history.customerGroupId !== ref.customerGroupId || history.materialVersion !== ref.version) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该材料与任务下没有这份可核对结果" });
  }
  const parsed = VisitSummarySchema.safeParse(review.summaryJson);
  const original = VisitSummarySchema.safeParse(history.snapshot.summary);
  if (!parsed.success || !original.success) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "这份历史整理结果暂不支持编辑，请联系管理员" });
  }
  const { snapshot, ...metadata } = history;
  return {
    review,
    originalSummary: original.data,
    result: {
      ...metadata, batchId: ref.batchId, taskId: run.taskId, taskVersion: run.taskVersion,
      summary: parsed.data, generatedSummary: snapshot.summary, delta: snapshot.delta, candidates: snapshot.candidates,
      ...(snapshot.candidateBindings ? { candidateBindings: snapshot.candidateBindings } : {}),
      confirmState: review.confirmState,
      reviewToken: materialReviewToken(ref.summaryId, review.summaryRaw, review.confirmState),
      canReview: permissions.canReview,
      visit: permissions.visit,
    },
  };
}

export function getMaterialResult(actor: CustomerActor, ref: VisitMaterialResultReference) {
  return withVisitMaterialTransaction(tx => readMaterialResultIn(tx, actor, ref).result);
}

export function reviewMaterialResult(actor: CustomerActor, input: ReviewMaterialResultInput) {
  return withVisitMaterialTransaction(tx => {
    if (!access(tx, actor, input).canReview) {
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权确认这次拜访的整理结果" });
    }
    const current = readMaterialResultIn(tx, actor, input);
    if (current.result.taskVersion !== input.expectedTaskVersion) {
      throw new TRPCError({ code: "CONFLICT", message: "整理任务已变化，请重新读取后核对" });
    }
    const desiredJson = JSON.stringify(input.summary);
    const desiredState = desiredJson === JSON.stringify(current.originalSummary) ? "human_confirmed" : "human_edited";
    if (current.result.confirmState === desiredState && JSON.stringify(current.result.summary) === desiredJson) {
      return current.result; // Same final state after a lost response; no new write.
    }
    assertUnmaskedContactWrite(input.visitId, input.summary, current.result.summary);
    if (current.result.reviewToken !== input.expectedReviewToken) {
      throw new TRPCError({ code: "CONFLICT", message: "核对结果已由其他操作修改，请重新读取后再提交" });
    }
    if (!updateVisitMaterialReview(tx, {
      visitId: input.visitId, summaryId: input.summaryId,
      previousRaw: current.review.summaryRaw, previousState: current.review.confirmState,
      summary: input.summary, confirmState: desiredState,
    })) {
      throw new TRPCError({ code: "CONFLICT", message: "核对结果已变化，请重新读取后再提交" });
    }
    return readMaterialResultIn(tx, actor, input).result;
  });
}
