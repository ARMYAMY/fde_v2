import { createHash } from "node:crypto";
import type { CustomerCommitmentRecord } from "@contracts/customerConfirmedCommitments";

export function commitmentSnapshotVersion(customerGroupId: number, items: readonly CustomerCommitmentRecord[]) {
  const identity = items.map(item => [item.id, item.version, item.confirmation, item.sourceType,
    item.originCandidateId, item.latestEvidenceCandidateId] as const).sort((left, right) => left[0] - right[0]);
  return createHash("sha256").update(JSON.stringify([customerGroupId, identity]), "utf8").digest("hex");
}
