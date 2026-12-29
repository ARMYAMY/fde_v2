import type { VisitSummary } from "./visitAnalysis";

/** Material identity is (visitId, materialVersion). Offsets are half-open UTF-16 indices. */
export type VisitAnalysisCitation = {
  materialVersion: number;
  quote: string;
  start: number;
  end: number;
  /** Display-only quote differs from the original; do not use it to locate raw text. */
  anonymized?: true;
};

export type VisitAnalysisCandidateValue =
  | { category: "need" | "risk"; content: string }
  | { category: "attitude"; content: string; person: string }
  | { category: "commitment"; content: string; owner: "customer" | "us"; dueDate: string | null };

export type VisitAnalysisCandidate = VisitAnalysisCandidateValue & {
  /** Stable within the analysis identified by summaryId. */
  id: string;
  evidence: VisitAnalysisCitation | null;
};

export type VisitAnalysisSnapshot = {
  summary: VisitSummary;
  delta: Record<string, unknown> | null;
  candidates: VisitAnalysisCandidate[];
  candidateBindings?: Record<string, number | null>;
};
