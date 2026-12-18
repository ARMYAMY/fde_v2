import { z } from "zod";
import { reviewMaterialResultInput, visitMaterialResultInput } from "./visitMaterialOrganization";
import type { CustomerCommitmentValue } from "./customerProfileComparison";

const commitmentValue = z.object({
  category: z.literal("commitment"), content: z.string(),
  owner: z.enum(["customer", "us"]), dueDate: z.string().nullable(),
});

export const confirmedCommitmentsInput = visitMaterialResultInput.extend({
  currentCandidates: z.array(z.object({
    candidateId: z.string().min(1),
    candidateVersion: z.number().int().positive(),
    value: commitmentValue,
  })).optional(),
});

export type ConfirmedCommitmentsInput = z.infer<typeof confirmedCommitmentsInput>;
export type CommitmentConfirmation = "accepted" | "unverified" | "system";

export type CustomerCommitmentRecord = {
  id: number;
  version: number;
  customerGroupId: number;
  sourceVisitId: number;
  sourceSummaryId: number | null;
  sourceType: string;
  confirmation: CommitmentConfirmation;
  value: Omit<CustomerCommitmentValue, "owner"> & { owner: string };
  canUpdate: boolean;
  originCandidateId: number | null;
  latestEvidenceCandidateId: number | null;
  evidenceSource: { candidateId: number; sourceVisitId: number; sourceSummaryId: number } | null;
};

export type CustomerCommitmentSnapshot = {
  customerGroupId: number;
  visitId: number;
  batchId: number;
  version: number;
  taskId: number;
  summaryId: number;
  analysisVersion: number;
  archiveSnapshotVersion: string;
  canReview: boolean;
  canWrite: boolean;
  items: CustomerCommitmentRecord[];
  relatedHistory: {
    candidateId: string;
    itemIds: number[];
    fingerprintCollisionIds: number[];
  }[];
};

const candidateIdentity = z.object({
  candidateId: z.string().min(1),
  // This is the immutable analysis version used by the displayed candidate.
  candidateVersion: z.number().int().positive(),
});
const adoptIdentity = candidateIdentity.extend({
  // The extraction_candidates CAS version can advance independently.
  expectedCandidateVersion: z.number().int().nonnegative(),
});
const targetIdentity = adoptIdentity.extend({
  targetId: z.number().int().positive(),
  targetVersion: z.number().int().nonnegative(),
});

export const commitmentReviewDecision = z.discriminatedUnion("operation", [
  adoptIdentity.extend({ operation: z.literal("create") }),
  targetIdentity.extend({
    operation: z.literal("update"),
    fields: z.object({ content: z.string().min(1).max(1000).optional(), dueDate: z.string().nullable().optional() })
      .strict().refine(fields => Object.keys(fields).length > 0, "请选择拟覆盖的承诺字段"),
  }),
  targetIdentity.extend({ operation: z.literal("attach_evidence") }),
  candidateIdentity.extend({ operation: z.literal("defer"), expectedCandidateVersion: z.number().int().nonnegative().optional() }),
]);

export const commitmentReviewInput = reviewMaterialResultInput.extend({
  analysisVersion: z.number().int().positive(),
  archiveSnapshotVersion: z.string().regex(/^[a-f0-9]{64}$/),
  decisions: z.array(commitmentReviewDecision),
});

export type CommitmentReviewDecision = z.infer<typeof commitmentReviewDecision>;
export type CommitmentReviewInput = z.infer<typeof commitmentReviewInput>;
export type CommitmentReviewDraft = {
  [Operation in CommitmentReviewDecision["operation"]]: Omit<
    Extract<CommitmentReviewDecision, { operation: Operation }>, "expectedCandidateVersion"
  >;
}[CommitmentReviewDecision["operation"]];
