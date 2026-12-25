import { createHash } from "node:crypto";
import type { Adoption } from "@contracts/knowledgePack";

function ordered(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]));
}

// Accept the previous serialization only for receipts issued before key ordering.
export function requestFingerprint(input: Adoption, legacy = false) {
  return createHash("sha256").update(JSON.stringify(input, legacy ? undefined : ordered)).digest("hex");
}

export function fingerprint(value:object) {
  return createHash("sha256").update(JSON.stringify(value,ordered)).digest("hex");
}
