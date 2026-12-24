import { createHash } from "node:crypto";
import type { AppendVisitMaterialsInput } from "@contracts/visitMaterialOrganization";
import type { CommitmentReviewInput } from "@contracts/customerConfirmedCommitments";

export function commitmentReviewDigest(actorId: number, input: CommitmentReviewInput) {
  return createHash("sha256").update(JSON.stringify([actorId, input]), "utf8").digest("hex");
}

export function materialSubmissionHash(input: AppendVisitMaterialsInput) {
  return createHash("sha256").update(JSON.stringify({
    customerGroupId: input.customerGroupId, visitId: input.visitId,
    content: input.content, fileName: input.fileName ?? null, participants: input.participants || null,
  }), "utf8").digest("hex");
}

/** Opaque comparison token, not an authorization credential. */
export function materialReviewToken(summaryId: number, summaryRaw: string, confirmState: string) {
  return createHash("sha256").update(JSON.stringify({ summaryId, summaryRaw, confirmState }), "utf8").digest("hex");
}
