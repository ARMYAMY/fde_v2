import { createHash } from "node:crypto";
import { verifiedLibraryMime } from "./libraryFormat";

// Match the upload validator, including its rejection of binary control bytes.
// The browser's preview is truncated and cannot serve as the source of a continuation.
export function decodeLibraryText(bytes: Buffer) {
  if (!verifiedLibraryMime("txt", bytes)) return null;
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
    : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

export function libraryTextVersion(
  identity: {
    userId: number; projectId: number; sourceDocumentId: number; sourceVersion: number;
    method: string; digest: string | null; extractionVersion?: number; locators?: unknown;
  },
  text: string
) {
  // Keep internal checksums and storage identities out of the public protocol.
  const version = createHash("sha256").update(JSON.stringify(identity));
  // The original reader has already computed the digest over all verified bytes.
  if (identity.method !== "original" || !identity.digest) version.update("\0").update(text, "utf16le");
  return version.digest("hex");
}
