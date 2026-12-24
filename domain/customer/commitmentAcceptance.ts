import type { VisitSummary, ActionItemCandidatePayload } from "../../contracts/visitAnalysis";
import type { VisitAnalysisCandidate } from "../../contracts/visitAnalysisHistory";

export function normalizeActionItemContent(value: string): string {
  return value.trim().toLowerCase().replace(/[\s ，。,.、；;：:]/gu, "");
}

export function matchesCommitmentUpdateTarget(target: { id: number; content: string }, content: string,
  boundTargetId: number | null, originalTargetId: number | null | undefined): boolean {
  return boundTargetId === target.id || originalTargetId === target.id
    || normalizeActionItemContent(target.content) === normalizeActionItemContent(content);
}

/** Scalar edits preserve the generated slots and all evidence identities. */
export function preservesReviewSources(original: unknown, edited: unknown, key = ""): boolean {
  if (key === "evidence" || key === "existingItemId") return JSON.stringify(original) === JSON.stringify(edited);
  if (Array.isArray(original)) {
    return Array.isArray(edited) && original.length === edited.length
      && original.every((value, index) => preservesReviewSources(value, edited[index]));
  }
  if (original !== null && typeof original === "object") {
    if (edited === null || typeof edited !== "object" || Array.isArray(edited)) return false;
    const before = original as Record<string, unknown>;
    const after = edited as Record<string, unknown>;
    return Object.keys(before).every(name => preservesReviewSources(before[name], after[name], name));
  }
  return true;
}

export function commitmentSlot(summary: VisitSummary, id: string) {
  const match = /^commitment:(customer|us):(0|[1-9]\d*)$/u.exec(id);
  if (!match) return null;
  const owner = match[1] as "customer" | "us";
  const entries = owner === "customer" ? summary.commitments.byCustomer : summary.commitments.byUs;
  const entry = entries[Number(match[2])];
  return entry ? { owner, entry } : null;
}

export function commitmentPayload(summary: VisitSummary, id: string): ActionItemCandidatePayload | null {
  const slot = commitmentSlot(summary, id);
  if (!slot) return null;
  const { entry, owner } = slot;
  return {
    type: "action_item", version: 1, content: entry.content.trim(), owner, dueDate: entry.dueDate,
    suggestedRole: entry.suggestedRole, suggestedPriority: entry.suggestedPriority,
    suggestionReason: entry.suggestionReason,
  };
}

export function validCommitmentDate(value: string | null) {
  if (value === null) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function matchesOriginalCommitment(summary: VisitSummary, candidate: VisitAnalysisCandidate) {
  const slot = commitmentSlot(summary, candidate.id);
  return !!slot && candidate.category === "commitment" && candidate.owner === slot.owner
    && candidate.content === slot.entry.content && candidate.dueDate === slot.entry.dueDate
    && (!candidate.evidence || candidate.evidence.quote === slot.entry.evidence.quote);
}
