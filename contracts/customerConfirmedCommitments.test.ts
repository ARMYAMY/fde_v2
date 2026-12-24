import { describe, expect, it } from "vitest";
import { commitmentReviewDecision } from "./customerConfirmedCommitments";

const identity = { candidateId: "commitment:us:0", candidateVersion: 4, expectedCandidateVersion: 0 };

describe("commitment review decisions", () => {
  it("keeps immutable candidate and database CAS versions separate", () => {
    expect(commitmentReviewDecision.parse({ ...identity, operation: "create" })).toEqual({ ...identity, operation: "create" });
    expect(commitmentReviewDecision.safeParse({ candidateId: identity.candidateId, candidateVersion: 4, operation: "create" }).success).toBe(false);
    expect(commitmentReviewDecision.parse({ candidateId: identity.candidateId, candidateVersion: 4, operation: "defer" }).operation).toBe("defer");
  });

  it("requires explicit numeric target versions and only actual supported update fields", () => {
    const update = { ...identity, operation: "update", targetId: 7, targetVersion: 0, fields: { dueDate: "2026-12-24" } };
    expect(commitmentReviewDecision.safeParse(update).success).toBe(true);
    expect(commitmentReviewDecision.safeParse({ ...update, targetVersion: undefined }).success).toBe(false);
    expect(commitmentReviewDecision.safeParse({ ...update, fields: {} }).success).toBe(false);
    expect(commitmentReviewDecision.safeParse({ ...update, fields: { owner: "customer" } }).success).toBe(false);
    expect(commitmentReviewDecision.safeParse({ ...identity, operation: "attach_evidence", targetId: 7, targetVersion: 0 }).success).toBe(true);
    expect(commitmentReviewDecision.safeParse({ ...identity, operation: "merge" }).success).toBe(false);
  });
});
