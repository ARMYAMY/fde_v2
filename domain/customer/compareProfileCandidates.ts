import type {
  CustomerCommitmentValue,
  CustomerProfileComparisonItem,
  CustomerProfileComparisonResult,
  CustomerProfileComparisonScope,
  CustomerProfileComparisonValue,
  CustomerProfileOldValue,
} from "../../contracts/customerProfileComparison";

import { validCommitmentDate } from "./commitmentAcceptance";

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
  value: CustomerProfileOldValue["value"];
}>;

function contentKey(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/gu, " ").replace(/[.。]$/u, "").trimEnd();
}

function commitmentSnapshot<Owner extends string>(
  { category, content, owner, dueDate }: Omit<CustomerCommitmentValue, "owner"> & { owner: Owner },
) {
  return { category, content, owner, dueDate };
}

function candidateSnapshot(value: CustomerProfileComparisonValue): CustomerProfileComparisonValue {
  if (value.category === "commitment") return commitmentSnapshot(value);
  if (value.category === "attitude") {
    return { category: value.category, content: value.content, person: value.person };
  }
  return { category: value.category, content: value.content };
}

function compareValues(
  candidate: CustomerCommitmentValue,
  old: CustomerProfileOldValue["value"],
): Pick<CustomerProfileComparisonItem, "status" | "reason"> {
  if (contentKey(candidate.content) !== contentKey(old.content)) {
    return { status: "needs_review", reason: "different_content" };
  }
  if (!validCommitmentDate(old.dueDate)) {
    return { status: "needs_review", reason: "unclear_due_date" };
  }
  if (candidate.owner !== old.owner) return { status: "conflict", reason: "different_owners" };

  const newDate = candidate.dueDate;
  const oldDate = old.dueDate;
  if (newDate && newDate !== oldDate) {
    return oldDate
      ? { status: "conflict", reason: "different_due_dates" }
      : { status: "supplement", reason: "additional_due_date" };
  }
  return { status: "duplicate", reason: "same_values" };
}

export function compareProfileCandidates(
  scope: CustomerProfileComparisonScope,
  candidates: readonly AnalysisCandidate[],
  profileItems: readonly ProfileActionItem[] | null,
  unverifiedItems: readonly ProfileActionItem[] = [],
): CustomerProfileComparisonResult {
  const confirmed = profileItems?.filter(
    (item) => item.confirmed && item.customerGroupId === scope.customerGroupId,
  );
  const unverified = unverifiedItems.filter((item) => item.customerGroupId === scope.customerGroupId);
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
          reason: newValue.category === "commitment" ? "archive_unavailable" : "category_unmapped",
        };
      }

      const key = contentKey(newValue.content);
      if (!key) {
        return { ...base, oldValues: [], targetKey: null, status: "needs_review", reason: "empty_content" };
      }
      const sameContent = confirmed.filter(({ value }) => contentKey(value.content) === key);
      const exact = sameContent.filter(({ value }) => value.owner === newValue.owner);
      // The model's same-action hint can locate older wording. It cannot prove
      // that a change in free text conveys identical facts.
      const related = confirmed.find((item) => item.id === candidate.existingItemId);
      const uncertainOwners = sameContent.filter(({ value }) => value.owner !== "customer" && value.owner !== "us");
      const matches = [...new Set([...exact, ...uncertainOwners, ...(related ? [related] : [])])];
      const foundOnlyOtherOwners = !matches.length && sameContent.length > 0;
      const oldValues = (foundOnlyOtherOwners ? sameContent : matches).map((item): CustomerProfileOldValue => ({
        targetKey: `action_item:${item.id}`,
        targetId: item.id,
        version: item.version,
        sourceVisitId: item.sourceVisitId,
        value: commitmentSnapshot(item.value),
      }));
      if (!validCommitmentDate(newValue.dueDate)) {
        return { ...base, oldValues, targetKey: null, status: "needs_review", reason: "unclear_due_date" };
      }
      if (!related && unverified.some((item) => item.id === candidate.existingItemId || contentKey(item.value.content) === key)) {
        return { ...base, oldValues, targetKey: null, status: "needs_review", reason: "unverified_old_value" };
      }
      const [old] = oldValues;
      if (!old) {
        return { ...base, oldValues, targetKey: null, status: "supplement", reason: "no_old_value" };
      }
      if (oldValues.length > 1) {
        return { ...base, oldValues, targetKey: null, status: "needs_review", reason: "multiple_old_values" };
      }
      if (old.value.owner !== "customer" && old.value.owner !== "us") {
        return { ...base, oldValues, targetKey: null, status: "needs_review", reason: "unclear_owner" };
      }
      if (foundOnlyOtherOwners) {
        return { ...base, oldValues, targetKey: null, status: "needs_review", reason: "owner_match_uncertain" };
      }
      const outcome = compareValues(newValue, old.value);
      const targetKey = outcome.status === "needs_review" ? null : old.targetKey;
      return { ...base, oldValues, targetKey, ...outcome };
    });

  return { ...scope, items };
}
