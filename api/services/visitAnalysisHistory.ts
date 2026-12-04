import { TRPCError } from "@trpc/server";
import type { VisitSummary } from "@contracts/visitAnalysis";
import type {
  VisitAnalysisCandidate,
  VisitAnalysisCitation,
  VisitAnalysisSnapshot,
} from "@contracts/visitAnalysisHistory";
import {
  listVisitAnalysisSnapshots,
  readVisitAnalysisSnapshot,
} from "@db/repositories/customer/visitAnalysisHistory";
import { assertCanReadVisitRawData, type VisitActor } from "./visitAccessPolicy";

export function buildVisitAnalysisSnapshot(
  material: { version: number; content: string },
  summary: VisitSummary,
  delta: VisitAnalysisSnapshot["delta"],
): VisitAnalysisSnapshot {
  function locate(quote: string): VisitAnalysisCitation | null {
    const start = material.content.indexOf(quote);
    // Repeated excerpts are ambiguous without additional evidence from the model.
    if (!quote || start === -1 || material.content.indexOf(quote, start + 1) !== -1) return null;
    return { materialVersion: material.version, quote, start, end: start + quote.length };
  }

  const candidates: VisitAnalysisCandidate[] = [
    ...summary.newNeeds.map((entry, index) => ({
      id: `need:${index}`,
      category: "need" as const,
      content: entry.content,
      evidence: locate(entry.evidence.quote),
    })),
    ...summary.attitudeChanges.map((entry, index) => ({
      id: `attitude:${index}`,
      category: "attitude" as const,
      content: entry.change,
      person: entry.person,
      evidence: locate(entry.evidence.quote),
    })),
    ...summary.riskSignals.map((entry, index) => ({
      id: `risk:${index}`,
      category: "risk" as const,
      content: entry.content,
      evidence: locate(entry.evidence.quote),
    })),
    ...(["customer", "us"] as const).flatMap(owner => {
      const commitments = owner === "customer" ? summary.commitments.byCustomer : summary.commitments.byUs;
      return commitments.map((entry, index) => ({
        id: `commitment:${owner}:${index}`,
        category: "commitment" as const,
        content: entry.content,
        owner,
        dueDate: entry.dueDate,
        evidence: locate(entry.evidence.quote),
      }));
    }),
  ];
  return { summary, delta, candidates };
}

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
