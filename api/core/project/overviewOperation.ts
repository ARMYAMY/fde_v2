import { createHash } from "node:crypto";

// The five tools accept flat schemas. Sort top-level keys so a retry need not
// preserve JSON property order. Neither the request nor credentials go in the key.
export function overviewFingerprint(action: string, input: object) {
  const fields = Object.entries(input).filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash("sha256").update(JSON.stringify([action, fields])).digest("hex");
}
