import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";

export const processedReviewStatuses = ["accepted", "rejected"];

type ExtractionEvidence = {
  parserType: string;
  contentText: string | null;
  locatorJson: Record<string, unknown> | null;
};

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
};
const normalize = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ");

export function candidateReviewPayload(payload: Record<string, unknown>) {
  const display = { ...payload };
  delete display.evidenceQuote;
  delete display.evidenceLocator;
  return display;
}

// This material is part of the persisted dedupe key format.
export function candidateDedupeMaterial(
  projectId: number,
  candidate: ProjectAiCandidate
) {
  const stableCandidate = { ...candidate } as Record<string, unknown>;
  delete stableCandidate.candidateKey;
  delete stableCandidate.dependsOnKeys;
  const material = {
    ...stableCandidate,
    ...(candidate.type === "action_item" ? { phaseCandidateKey: null } : {}),
    evidenceQuote: normalize(candidate.evidenceQuote),
  };
  return `${projectId}|${candidate.type}|${canonical(material)}`;
}

export function quoteExists(text: string, quote: string) {
  return normalize(text).includes(normalize(quote));
}

export function resolveEvidenceLocator(
  extraction: ExtractionEvidence,
  quote: string
) {
  const text = extraction.contentText ?? "";
  const exactStart = text.indexOf(quote);
  const items =
    (
      extraction.locatorJson as {
        items?: Array<Record<string, unknown>>;
      } | null
    )?.items ?? [];
  if (extraction.parserType === "spreadsheet") {
    const needle = normalize(quote);
    if (!needle) return null;
    const lines = text.split("\n");
    const matches = items.filter((item, index) => {
      const row = typeof item.start === "number" && typeof item.end === "number"
        ? text.slice(item.start, item.end)
        : lines.length === items.length ? lines[index] : "";
      return normalize(row).includes(needle);
    });
    return matches.length === 1 ? matches[0] : null;
  }
  if (exactStart >= 0) {
    const exactEnd = exactStart + quote.length;
    const located = items.find(
      item =>
        typeof item.start === "number" &&
        typeof item.end === "number" &&
        exactStart >= item.start &&
        exactEnd <= item.end
    );
    return located ?? { kind: "text", start: exactStart, end: exactEnd };
  }
  if (extraction.parserType === "image_ocr" && quoteExists(text, quote))
    return items[0] ?? { kind: "image", block: 0 };
  return null;
}
