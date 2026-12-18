export type ArchiveReviewCandidate = {
  id: string;
  fieldKey: string;
  label: string;
  notice?: string;
} & (
  | { kind: "single"; before: string | null; incoming: string }
  | { kind: "list"; before: readonly string[] | null; incoming: readonly string[] }
  | { kind: "new" | "unresolved"; before: null; incoming: string }
  | { kind: "evidence"; before: string; incoming: string; evidence: ArchiveEvidenceAddition }
);

export type ArchiveEvidenceAddition = { source: string; proposal?: string };

export type ArchiveReviewGroup = {
  id: string;
  label: string;
  candidates: readonly ArchiveReviewCandidate[];
};

export type ArchiveDecision = "replace" | "append" | "merge" | "attach_evidence" | "defer";
export type ArchiveDecisions = ReadonlyMap<string, ArchiveDecision>;
export type ArchiveReviewValue = string | readonly string[] | null;

type ArchiveChange = {
  fieldKey: string;
  label: string;
  before: ArchiveReviewValue;
  after: Exclude<ArchiveReviewValue, null>;
  evidence?: ArchiveEvidenceAddition;
};

const singleDecisions: readonly ArchiveDecision[] = ["replace", "defer"];
const listDecisions: readonly ArchiveDecision[] = ["replace", "append", "merge", "defer"];
const newDecisions: readonly ArchiveDecision[] = ["append", "defer"];
const unresolvedDecisions: readonly ArchiveDecision[] = ["defer"];
const evidenceDecisions: readonly ArchiveDecision[] = ["attach_evidence", "defer"];

export function archiveDecisionOptions(candidate: ArchiveReviewCandidate): readonly ArchiveDecision[] {
  switch (candidate.kind) {
    case "single": return singleDecisions;
    case "list": return listDecisions;
    case "new": return newDecisions;
    case "unresolved": return unresolvedDecisions;
    case "evidence": return evidenceDecisions;
  }
}

export function setArchiveDecision(
  decisions: ArchiveDecisions,
  candidates: readonly ArchiveReviewCandidate[],
  decision: ArchiveDecision | undefined,
): ArchiveDecisions {
  const next = new Map(decisions);
  for (const candidate of candidates) {
    if (decision === undefined) next.delete(candidate.id);
    else if (archiveDecisionOptions(candidate).includes(decision)) next.set(candidate.id, decision);
  }
  return next;
}

function sameValue(before: ArchiveReviewValue, after: Exclude<ArchiveReviewValue, null>): boolean {
  if (typeof before === "string" || typeof after === "string" || before === null) return before === after;
  return before.length === after.length && before.every((entry, index) => entry === after[index]);
}

// Comparison order determines how operations on a field accumulate.
// Candidates for the same field share a value kind and an original value from one snapshot.
export function previewCustomerArchive(groups: readonly ArchiveReviewGroup[], decisions: ArchiveDecisions) {
  const byField = new Map<string, ArchiveChange>();
  const deferred: ArchiveReviewCandidate[] = [];

  for (const { candidates } of groups) {
    for (const candidate of candidates) {
      const decision = decisions.get(candidate.id);
      if (decision === undefined || !archiveDecisionOptions(candidate).includes(decision)) continue;
      if (decision === "defer") {
        deferred.push(candidate);
        continue;
      }

      const { fieldKey, label } = candidate;
      if (candidate.kind === "evidence") {
        byField.set(fieldKey, { fieldKey, label, before: candidate.before, after: candidate.before, evidence: candidate.evidence });
        continue;
      }
      const current = byField.get(fieldKey);
      const before = current ? current.before : candidate.before;
      let after = candidate.incoming;
      if (candidate.kind === "list" && decision !== "replace") {
        const value = current?.after ?? before;
        const previous = value !== null && typeof value !== "string" ? value : [];
        const seen = new Set(previous);
        const additions = decision === "append" ? candidate.incoming : candidate.incoming.filter((entry) => {
          if (seen.has(entry)) return false;
          seen.add(entry);
          return true;
        });
        after = [...previous, ...additions];
      }
      byField.set(fieldKey, { fieldKey, label, before, after });
    }
  }

  return {
    changes: [...byField.values()].filter(({ before, after, evidence }) => evidence || !sameValue(before, after)),
    deferred,
  };
}
