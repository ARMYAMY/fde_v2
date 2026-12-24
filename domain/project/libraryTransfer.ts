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

// No title, MIME or storage-key fallback for unverified legacy originals.
export function verifiedMetadata(item: {
  originalFileName: string | null;
  fileSize: number | null;
  fileSha256: string | null;
}) {
  const { originalFileName: name, fileSize, fileSha256 } = item;
  if (!name || /[\\/:\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      Array.from(name).some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) ||
      fileSize === null || !Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > libraryFileLimit ||
      !fileSha256 || !/^[a-f0-9]{64}$/i.test(fileSha256)) return null;
  const suffix = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (name.lastIndexOf(".") <= 0 || !libraryExtensions.some(ext => ext === suffix)) return null;
  return { fileName: name, fileSize, fileSha256 };
}

/** A restore or a membership change can leave both the bytes and final access unchanged. */
export function sameOriginal(a: OriginalBinding, b: OriginalBinding) {
  return a.projectId === b.projectId && a.sourceDocumentId === b.sourceDocumentId &&
    a.membershipId === b.membershipId && a.projectVersion === b.projectVersion &&
    a.version === b.version && a.storageKey === b.storageKey && a.fileName === b.fileName &&
    a.fileSize === b.fileSize && a.fileSha256 === b.fileSha256;
}
