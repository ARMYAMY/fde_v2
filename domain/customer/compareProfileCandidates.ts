import type {
  CustomerCommitmentValue,
  CustomerProfileComparisonItem,
  CustomerProfileComparisonResult,
  CustomerProfileComparisonScope,
  CustomerProfileComparisonValue,
  CustomerProfileOldValue,
} from "../../contracts/customerProfileComparison";

type AnalysisCandidate = Readonly<{
  id: string;
  version: number;
  customerGroupId: number;
  sourceVisitId: number;
  sourceSummaryId: number;
  existingItemId?: number | null;
  value: CustomerProfileComparisonValue;
}>;

// The caller supplies confirmation of the compared fields from the authoritative
// profile source. Human changes to task status alone cannot establish that.
type ProfileActionItem = Readonly<{
  id: number;
  version: number;
  customerGroupId: number;
  sourceVisitId: number;
  confirmed: boolean;
  value: CustomerCommitmentValue;
}>;

function contentKey(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/gu, " ").replace(/[.。]$/u, "").trimEnd();
}

function commitmentSnapshot(
  { category, content, owner, dueDate }: CustomerCommitmentValue,
): CustomerCommitmentValue {
  return { category, content, owner, dueDate };
}

function candidateSnapshot(value: CustomerProfileComparisonValue): CustomerProfileComparisonValue {
  if (value.category === "commitment") return commitmentSnapshot(value);
  if (value.category === "attitude") {
    return { category: value.category, content: value.content, person: value.person };
  }
  return { category: value.category, content: value.content };
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function compareValues(
  candidate: CustomerCommitmentValue,
  old: CustomerCommitmentValue,
): Pick<CustomerProfileComparisonItem, "status" | "reason"> {
  if (contentKey(candidate.content) !== contentKey(old.content)) {
    return { status: "needs_review", reason: "different_content" };
  }
  if (candidate.owner !== old.owner) return { status: "conflict", reason: "different_owners" };

  const newDate = candidate.dueDate?.trim() || null;
  const oldDate = old.dueDate?.trim() || null;
  if (newDate !== oldDate && newDate && oldDate) {
    return isCalendarDate(newDate) && isCalendarDate(oldDate)
      ? { status: "conflict", reason: "different_due_dates" }
      : { status: "needs_review", reason: "unclear_due_date" };
  }
  if (newDate && !oldDate) {
    return isCalendarDate(newDate)
      ? { status: "supplement", reason: "additional_due_date" }
      : { status: "needs_review", reason: "unclear_due_date" };
  }
  return { status: "duplicate", reason: "same_values" };
}

export function compareProfileCandidates(
  scope: CustomerProfileComparisonScope,
  candidates: readonly AnalysisCandidate[],
  profileItems: readonly ProfileActionItem[] | null,
): CustomerProfileComparisonResult {
  const confirmed = profileItems?.filter(
    (item) => item.confirmed && item.customerGroupId === scope.customerGroupId,
  );
  const items = candidates
    .filter(
      (candidate) => candidate.customerGroupId === scope.customerGroupId
        && candidate.sourceVisitId === scope.visitId
        && candidate.sourceSummaryId === scope.summaryId,
    )
    .map((candidate): CustomerProfileComparisonItem => {
      const newValue = candidateSnapshot(candidate.value);
      const base = {
        candidateId: candidate.id,
        candidateVersion: candidate.version,
        groupKey: newValue.category,
        newValue,
      } as const;

      // An unavailable archive is distinct from a successful read with no match.
      if (!confirmed || newValue.category !== "commitment") {
        return {
          ...base,
          oldValues: [],
          targetKey: null,
          status: "unavailable",
          reason: "archive_unavailable",
        };
      }

      const key = contentKey(newValue.content);
      const exact = confirmed.filter(
        ({ value }) => value.owner === newValue.owner && contentKey(value.content) === key,
      );
      // The model's same-action hint can locate older wording. It cannot prove
      // that a change in free text conveys identical facts.
      const related = confirmed.find((item) => item.id === candidate.existingItemId);
      const matches = related && !exact.includes(related) ? [...exact, related] : exact;
      const oldValues = matches.map((item): CustomerProfileOldValue => ({
        targetKey: `action_item:${item.id}`,
        version: item.version,
        sourceVisitId: item.sourceVisitId,
        value: commitmentSnapshot(item.value),
      }));
      const [old] = oldValues;
      if (!old) {
        return { ...base, oldValues, targetKey: null, status: "supplement", reason: "no_old_value" };
      }
      if (oldValues.length > 1) {
        return { ...base, oldValues, targetKey: null, status: "needs_review", reason: "multiple_old_values" };
      }
      const outcome = compareValues(newValue, old.value);
      const targetKey = outcome.reason === "different_content" ? null : old.targetKey;
      return { ...base, oldValues, targetKey, ...outcome };
    });

  return { ...scope, items };
}
