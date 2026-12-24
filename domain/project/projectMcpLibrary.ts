import { z } from "zod";
import { libraryExtensions } from "../../contracts/libraryUpload";
import { EvidenceLocatorSchema } from "../../contracts/projectMemoryAi";
import { libraryDisplayName, libraryStage } from "./libraryMetadata";

export function fileInfo(row: {
  id: number; projectId: number; title: string; originalFileName: string | null;
  fileSize: number | null; materialStage: string | null; uploader: string | null;
  createdAt: Date | null; occurredAt: Date;
}, canReadRaw: boolean) {
  const name = libraryDisplayName(row.title, canReadRaw ? row.originalFileName : null);
  const extension = row.originalFileName?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  return {
    projectId: row.projectId, sourceDocumentId: row.id, name,
    format: libraryExtensions.find(value => value === extension) ?? null,
    size: row.fileSize, stage: libraryStage(row.materialStage),
    uploader: row.uploader || "原项目成员",
    uploadedAt: (row.createdAt ?? row.occurredAt).toISOString(),
  };
}

type Source = {
  sourceType: string; originalFileName: string | null; mimeType: string | null;
  storageKey: string | null; fileSha256: string | null; hasText: boolean;
};
type Extraction = {
  status: string; fileSha256: string | null; hasText: boolean; requiresReview: number;
};

export function readingMethod(
  source: Source, format: string | null, extraction: Extraction | undefined
): "original" | "history" | "extraction" | "unsupported" {
  const mime = source.mimeType?.split(";")[0].trim().toLowerCase();
  if (source.storageKey && (format === "md" || format === "txt") &&
      (!mime || ["text/plain", "text/markdown", "text/x-markdown", "application/octet-stream"].includes(mime)))
    return "original";
  if (!source.storageKey && !source.originalFileName && !source.fileSha256 && source.hasText &&
      !["file", "upload", "external_link"].includes(source.sourceType))
    return "history";
  if (extraction?.hasText && extraction.fileSha256 === source.fileSha256 &&
      (extraction.status === "confirmed" || (extraction.status === "ready" && !extraction.requiresReview)))
    return "extraction";
  return "unsupported";
}

// Parser locators use JavaScript string offsets. Keep the same half-open coordinates.
export function textSegment(text: string, offset: number, limit: number) {
  const splitsPair = (at: number) =>
    at > 0 && at < text.length &&
    /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]);
  if (offset < 0 || offset > text.length || splitsPair(offset)) return null;
  let end = Math.min(text.length, offset + limit);
  if (splitsPair(end)) end += limit === 1 ? 1 : -1;
  const done = end === text.length;
  return { text: text.slice(offset, end), start: offset, end, done, nextOffset: done ? null : end };
}

// The document worker also persists slides and image offsets, beyond the AI evidence contract.
const range = { start: z.int().nonnegative(), end: z.int().positive() };
const locator = z.union([
  z.object({ kind: z.literal("pptx"), slide: z.int().positive(), ...range }),
  z.object({ kind: z.literal("image"), block: z.int().nonnegative(), ...range }),
  EvidenceLocatorSchema,
]);

export function segmentLocators(value: unknown, start: number, end: number, skip = 0) {
  const items = value && typeof value === "object" && "items" in value ? value.items : null;
  const locators: z.output<typeof locator>[] = [];
  if (Array.isArray(items)) {
    for (const item of items) {
      const result = locator.safeParse(item);
      if (!result.success) continue;
      const position = result.data;
      if ("start" in position && position.start !== undefined && position.end !== undefined) {
        if (position.start >= position.end || position.end <= start || position.start >= end) continue;
      } else if (start !== 0) continue; // Older rows have no offsets. Never guess their position.
      if (skip > 0) {
        skip--;
        continue;
      }
      if (locators.length === 50) return { locators, locatorsTruncated: true };
      locators.push(position);
    }
  }
  return { locators, locatorsTruncated: false };
}
