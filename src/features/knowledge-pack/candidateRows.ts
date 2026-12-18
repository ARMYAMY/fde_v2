import type { VisitSummary } from "@contracts/visitAnalysis";
import type { VisitAnalysisCandidate, VisitAnalysisCandidateValue } from "@contracts/visitAnalysisHistory";
import type { ReviewPath } from "@/components/knowledge-pack/reviewFields";

export type CandidateReviewRow = {
  summaryId: number;
  analysisVersion: number;
  candidate: Readonly<VisitAnalysisCandidate>;
  originPath: ReviewPath | null;
  generatedValue: VisitAnalysisCandidateValue;
  existingItemId: number | null;
  current:
    | { status: "available"; path: ReviewPath; value: VisitAnalysisCandidateValue }
    | { status: "unavailable"; reason: "missing" | "ambiguous" | "untracked_edit" };
};

type CandidateSlot = {
  id: string;
  path: ReviewPath;
  value: VisitAnalysisCandidateValue;
  quote: string;
  existingItemId: number | null;
};

function slots(summary: VisitSummary): CandidateSlot[] {
  return [
    ...summary.newNeeds.map((entry, index) => ({
      id: `need:${index}`, path: ["newNeeds", index],
      value: { category: "need" as const, content: entry.content },
      quote: entry.evidence.quote, existingItemId: null,
    })),
    ...summary.attitudeChanges.map((entry, index) => ({
      id: `attitude:${index}`, path: ["attitudeChanges", index],
      value: { category: "attitude" as const, content: entry.change, person: entry.person },
      quote: entry.evidence.quote, existingItemId: null,
    })),
    ...summary.riskSignals.map((entry, index) => ({
      id: `risk:${index}`, path: ["riskSignals", index],
      value: { category: "risk" as const, content: entry.content },
      quote: entry.evidence.quote, existingItemId: null,
    })),
    ...(["customer", "us"] as const).flatMap(owner => {
      const key = owner === "customer" ? "byCustomer" : "byUs";
      return summary.commitments[key].map((entry, index) => ({
        id: `commitment:${owner}:${index}`, path: ["commitments", key, index],
        value: { category: "commitment" as const, content: entry.content, owner, dueDate: entry.dueDate },
        quote: entry.evidence.quote, existingItemId: entry.existingItemId,
      }));
    }),
  ];
}

function businessValue(candidate: VisitAnalysisCandidate): VisitAnalysisCandidateValue {
  const { category, content } = candidate;
  if (category === "attitude") return { category, content, person: candidate.person };
  if (category === "commitment") return { category, content, owner: candidate.owner, dueDate: candidate.dueDate };
  return { category, content };
}

function sameSource(left: CandidateSlot, right: CandidateSlot) {
  return left.value.category === right.value.category && left.quote.length > 0
    && left.quote === right.quote && left.existingItemId === right.existingItemId;
}

/** Known paths are valid only while the caller preserves an already verified
 * session association through scalar edits. Restored drafts must be rematched. */
export function buildCandidateReviewRows(
  analysis: {
    summaryId: number;
    analysisVersion: number;
    generatedSummary: VisitSummary;
    candidates: readonly VisitAnalysisCandidate[];
  },
  currentSummary: VisitSummary | null,
  knownOriginPaths: ReadonlyMap<string, ReviewPath> = new Map(),
): CandidateReviewRow[] {
  const generated = slots(analysis.generatedSummary);
  const current = currentSummary ? slots(currentSummary) : [];
  const unchanged = JSON.stringify(currentSummary) === JSON.stringify(analysis.generatedSummary);

  return analysis.candidates.map(candidate => {
    const generatedValue = businessValue(candidate);
    const origin = generated.find(slot => slot.id === candidate.id);
    const row: CandidateReviewRow = {
      summaryId: analysis.summaryId, analysisVersion: analysis.analysisVersion, candidate,
      originPath: origin?.path ?? null, generatedValue, existingItemId: origin?.existingItemId ?? null,
      current: { status: "unavailable", reason: "untracked_edit" },
    };
    if (!currentSummary || !origin || JSON.stringify(origin.value) !== JSON.stringify(generatedValue)) return row;
    if (analysis.candidates.filter(entry => entry.id === candidate.id).length !== 1) {
      return { ...row, current: { status: "unavailable", reason: "ambiguous" } };
    }
    if (unchanged) {
      return { ...row, current: { status: "available", path: origin.path, value: origin.value } };
    }

    const knownPath = knownOriginPaths.get(candidate.id);
    if (knownPath) {
      const pathKey = JSON.stringify(knownPath);
      const uses = [...knownOriginPaths.values()].filter(path => JSON.stringify(path) === pathKey);
      const matched = current.find(slot => JSON.stringify(slot.path) === pathKey);
      if (uses.length !== 1) return { ...row, current: { status: "unavailable", reason: "ambiguous" } };
      if (!matched || !sameSource(origin, matched)) return row;
      return { ...row, current: { status: "available", path: matched.path, value: matched.value } };
    }

    const matches = current.filter(slot => sameSource(origin, slot));
    if (matches.length === 0) return { ...row, current: { status: "unavailable", reason: "missing" } };
    if (matches.length !== 1 || generated.filter(slot => sameSource(origin, slot)).length !== 1) {
      return { ...row, current: { status: "unavailable", reason: "ambiguous" } };
    }
    return { ...row, current: { status: "available", path: matches[0].path, value: matches[0].value } };
  });
}
