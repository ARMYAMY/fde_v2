import { createHash } from "node:crypto";
import type { Adoption } from "@contracts/knowledgePack";

export function requestFingerprint(input: Adoption) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
