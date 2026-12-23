import { createHash } from "crypto";
import type { ActionItemCandidatePayload } from "@contracts/visitAnalysis";
import { normalizeActionItemContent } from "../../domain/customer/commitmentAcceptance";
export { normalizeActionItemContent } from "../../domain/customer/commitmentAcceptance";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

function stableValue(value: unknown): unknown {
  if (typeof value === "string") return normalizeText(value);
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stableValue(child)])
    );
  }
  return value;
}

export function canonicalizeCandidatePayload(payload: ActionItemCandidatePayload): string {
  return JSON.stringify(stableValue(payload));
}

export function makeActionItemFingerprint(input: {
  groupId: number;
  owner: "customer" | "us";
  content: string;
}): string {
  return sha256(`${input.groupId}|${input.owner}|${normalizeActionItemContent(input.content)}`).slice(0, 32);
}

export function makeCandidateDedupeKey(input: {
  sourceVisitId: number;
  candidateType: "action_item";
  operation: "create" | "attach_evidence";
  targetEntityId: number | null;
  payload: ActionItemCandidatePayload;
  evidenceQuote: string;
  evidenceStart: number | null;
  evidenceEnd: number | null;
}): string {
  const evidenceIdentity =
    input.evidenceStart != null && input.evidenceEnd != null
      ? `${input.evidenceStart}:${input.evidenceEnd}`
      : sha256(normalizeText(input.evidenceQuote));
  return sha256(
      [
        input.sourceVisitId,
        input.candidateType,
        input.operation,
        input.targetEntityId ?? "none",
        canonicalizeCandidatePayload(input.payload),
        evidenceIdentity,
      ].join("|")
    );
}

