import type { ActionItemCandidatePayload } from "./visitAnalysis";

export type CustomerCommitmentValue = Readonly<
  Pick<ActionItemCandidatePayload, "content" | "owner" | "dueDate"> & { category: "commitment" }
>;

export type CustomerProfileComparisonValue =
  | CustomerCommitmentValue
  | Readonly<{ category: "need" | "risk"; content: string }>
  | Readonly<{ category: "attitude"; person: string; content: string }>;

export type CustomerProfileTargetKey = `action_item:${number}`;

export type CustomerProfileOldValue = Readonly<{
  targetKey: CustomerProfileTargetKey;
  targetId?: number;
  version: number;
  sourceVisitId: number;
  value: Readonly<Omit<CustomerCommitmentValue, "owner"> & { owner: string }>;
}>;

export type CustomerProfileComparisonStatus =
  | "duplicate"
  | "supplement"
  | "conflict"
  | "needs_review"
  | "unavailable";

export type CustomerProfileComparisonReason =
  | "same_values"
  | "no_old_value"
  | "additional_due_date"
  | "different_due_dates"
  | "different_owners"
  | "owner_match_uncertain"
  | "different_content"
  | "empty_content"
  | "unclear_due_date"
  | "unclear_owner"
  | "multiple_old_values"
  | "unverified_old_value"
  | "category_unmapped"
  | "archive_unavailable";

export type CustomerProfileComparisonItem = Readonly<{
  candidateId: string;
  /** Immutable analysis version from #222. */
  candidateVersion: number;
  groupKey: CustomerProfileComparisonValue["category"];
  status: CustomerProfileComparisonStatus;
  reason: CustomerProfileComparisonReason;
  targetKey: CustomerProfileTargetKey | null;
  oldValues: readonly CustomerProfileOldValue[];
  newValue: CustomerProfileComparisonValue;
}>;

export type CustomerProfileComparisonScope = Readonly<{
  customerGroupId: number;
  visitId: number;
  summaryId: number;
}>;

export type CustomerProfileComparisonResult = CustomerProfileComparisonScope & Readonly<{
  items: readonly CustomerProfileComparisonItem[];
}>;
