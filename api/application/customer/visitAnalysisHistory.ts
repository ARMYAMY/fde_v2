import { TRPCError } from "@trpc/server";
import {
  listVisitAnalysisSnapshots,
  readVisitAnalysisSnapshot,
} from "@db/repositories/customer/visitAnalysisHistory";
import { assertCanReadVisitRawData, type VisitActor } from "../../services/visitAccessPolicy";

export async function listVisitAnalysisHistory(actor: VisitActor, visitId: number) {
  await assertCanReadVisitRawData(actor, visitId);
  return listVisitAnalysisSnapshots(visitId);
}

export async function getVisitAnalysisHistory(actor: VisitActor, visitId: number, summaryId: number) {
  await assertCanReadVisitRawData(actor, visitId);
  const result = readVisitAnalysisSnapshot(visitId, summaryId);
  if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "该拜访下没有这份分析" });
  const { snapshot, ...metadata } = result;
  return { ...metadata, ...snapshot };
}
