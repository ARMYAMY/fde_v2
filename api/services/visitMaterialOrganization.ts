import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import {
  ensureVisitMaterialRunsTable,
  getVisitMaterialRunForTask,
  listVisitMaterialRuns,
  startVisitMaterialRun,
} from "@db/repositories/customer/visitMaterialRuns";
import { listVisitMaterials, readVisitMaterials } from "@db/repositories/customer/visitMaterials";
import { customers } from "@db/schema";
import { getDb, type AppDatabase, type AppTransaction } from "../queries/connection";
import { canWriteCustomerGroupIn, type CustomerActor } from "./customerPolicy";
import { assertVisitAiAnalysisEnabled } from "./featureFlags";
import { assertCanReadVisitRawData, canReviewVisit } from "./visitAccessPolicy";

type VisitRef = { customerGroupId: number; visitId: number };
type MaterialRef = VisitRef & { version: number };

function requireVisit(visitId: number, reader: AppDatabase | AppTransaction = getDb()) {
  const visit = reader.select({
    groupId: customers.customerGroupId,
    source: customers.source,
  }).from(customers).where(eq(customers.id, visitId)).get();
  if (!visit || visit.groupId == null || visit.source === "deleted") {
    throw new TRPCError({ code: "NOT_FOUND", message: "拜访记录不存在" });
  }
  return visit.groupId;
}

async function assertMaterialAccess(actor: CustomerActor, ref: VisitRef) {
  if (requireVisit(ref.visitId) !== ref.customerGroupId) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该客户下没有这条拜访记录" });
  }
  await assertCanReadVisitRawData(actor, ref.visitId);
}

function assertMaintenance(actor: CustomerActor, groupId: number, reader: AppDatabase | AppTransaction = getDb()) {
  if (!canWriteCustomerGroupIn(reader, actor, groupId)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有该客户的维护成员可以整理拜访资料" });
  }
}

export async function assertCanOrganizeVisitMaterials(actor: CustomerActor, visitId: number) {
  const groupId = requireVisit(visitId);
  await assertCanReadVisitRawData(actor, visitId);
  assertMaintenance(actor, groupId);
}

function batchStatus(taskStatus?: string) {
  switch (taskStatus) {
    case "done": return "done" as const;
    case "failed": return "failed" as const;
    case "running":
    case "pending": return "organizing" as const;
    default: return "pending" as const;
  }
}

export async function listMaterialBatches(actor: CustomerActor, ref: VisitRef) {
  await assertMaterialAccess(actor, ref);
  const runs = new Map(listVisitMaterialRuns(ref.visitId).map(run => [run.version, run.status]));
  return {
    canOrganize: canWriteCustomerGroupIn(getDb(), actor, ref.customerGroupId),
    batches: listVisitMaterials(ref.visitId).map(material => ({
      ...material,
      status: batchStatus(runs.get(material.version)),
    })),
  };
}

export async function getMaterialBatch(actor: CustomerActor, ref: MaterialRef) {
  await assertMaterialAccess(actor, ref);
  const material = readVisitMaterials(ref.visitId, ref.version);
  if (!material?.content.trim()) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该批次缺少已登记的原文" });
  }
  const canReview = await canReviewVisit(actor, ref.visitId);
  const run = listVisitMaterialRuns(ref.visitId).find(row => row.version === ref.version);
  return {
    ...material,
    canOrganize: canWriteCustomerGroupIn(getDb(), actor, ref.customerGroupId),
    canReview,
    status: batchStatus(run?.status),
    progress: run?.progress ?? 0,
    resultId: run?.resultId ?? null,
  };
}

export async function organizeMaterialBatch(actor: CustomerActor, ref: MaterialRef) {
  await assertMaterialAccess(actor, ref);
  assertMaintenance(actor, ref.customerGroupId);
  assertVisitAiAnalysisEnabled();
  if (!readVisitMaterials(ref.visitId, ref.version)?.content.trim()) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该批次缺少已登记的原文，无法整理" });
  }
  if (!ensureVisitMaterialRunsTable()) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "当前数据库需升级后才能整理已登记的资料" });
  }
  const run = startVisitMaterialRun(ref, actor.id, tx => {
    if (requireVisit(ref.visitId, tx) !== ref.customerGroupId) {
      throw new TRPCError({ code: "NOT_FOUND", message: "该客户下没有这条拜访记录" });
    }
    assertMaintenance(actor, ref.customerGroupId, tx);
  });
  if (run.done) {
    throw new TRPCError({ code: "CONFLICT", message: "该批次已整理，请打开已有整理结果" });
  }
  return run;
}

export async function assertCanReadMaterialRun(actor: CustomerActor, taskId: number) {
  const run = getVisitMaterialRunForTask(taskId);
  if (run) await assertCanReadVisitRawData(actor, run.visitId);
}
