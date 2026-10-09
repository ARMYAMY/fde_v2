import type { ActionItemCandidatePayload } from "@contracts/visitAnalysis";

export function buildAttachEvidenceUpdate(input: {
  evidenceQuote: string;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  sourceSummaryId: number;
  payload: ActionItemCandidatePayload;
  now: Date;
}) {
  return {
    evidenceQuote: input.evidenceQuote,
    evidenceStart: input.evidenceStart,
    evidenceEnd: input.evidenceEnd,
    proposedEvidence: input.evidenceQuote,
    proposedAssigneeRole: input.payload.suggestedRole,
    proposedPriority: input.payload.suggestedPriority,
    assignmentProposalReason: input.payload.suggestionReason,
    proposalSummaryId: input.sourceSummaryId,
    updatedAt: input.now,
  };
}

