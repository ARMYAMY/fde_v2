import { createHash } from "node:crypto";

// Stable field order is supplied by the caller. Persist only the digest, never a token or file body.
export function libraryWriteIdentity(kind: "metadata" | "upload", fields: readonly (string | number | undefined)[]) {
  return createHash("sha256").update(JSON.stringify(["mcp-library", kind, ...fields])).digest("hex");
}
