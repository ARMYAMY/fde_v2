import { libraryExtensions, libraryFileLimit } from "../../contracts/libraryUpload";
import type { DownloadInput } from "../../contracts/projectMcpDownload";

export type OriginalBinding = Readonly<DownloadInput & {
  projectVersion: number;
  membershipId: number | null;
  version: number;
  storageKey: string;
  fileName: string;
  fileSize: number;
  fileSha256: string;
}>;

// Reject unusable names before allocating a ticket. The separately distributed
// helper validates again at the local filesystem boundary.
const deviceName = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;

// No title, MIME or storage-key fallback for unverified legacy originals.
export function verifiedMetadata(item: {
  originalFileName: string | null;
  fileSize: number | null;
  fileSha256: string | null;
}) {
  const { originalFileName: name, fileSize, fileSha256 } = item;
  if (!name || name.length > 255 || deviceName.test(name.trimStart()) ||
      /[<>:"/\\|?*\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(name) ||
      fileSize === null || !Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > libraryFileLimit ||
      !fileSha256 || !/^[a-f0-9]{64}$/i.test(fileSha256)) return null;
  const dot = name.lastIndexOf(".");
  const suffix = name.slice(dot + 1).toLowerCase();
  if (dot <= 0 || !/[^. ]/.test(name.slice(0, dot)) || !libraryExtensions.some(ext => ext === suffix)) return null;
  return { fileName: name, fileSize, fileSha256 };
}

/** A restore or a membership change can leave both the bytes and final access unchanged. */
export function sameOriginal(a: OriginalBinding, b: OriginalBinding) {
  return a.projectId === b.projectId && a.sourceDocumentId === b.sourceDocumentId &&
    a.membershipId === b.membershipId && a.projectVersion === b.projectVersion &&
    a.version === b.version && a.storageKey === b.storageKey && a.fileName === b.fileName &&
    a.fileSize === b.fileSize && a.fileSha256 === b.fileSha256;
}
