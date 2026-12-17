import { libraryStages } from "@contracts/libraryUpload";
import type { BatchItem } from "./batchUpload";

// The tab only remembers how to look up unresolved writes. Never trust cached outcomes.
export function recoveryKey(projectId: number, actorId: number) {
  return "library-uploads:" + projectId + ":" + actorId;
}

export function readUploads(key: string): BatchItem[] {
  try {
    const rows: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(rows)) return [];
    const items = new Map<string, BatchItem>();
    for (const row of rows) {
      if (!row || typeof row.id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id)
          || typeof row.name !== "string" || !libraryStages.includes(row.stage)
          || typeof row.occurredAt !== "string" || !Number.isFinite(Date.parse(row.occurredAt))) continue;
      items.set(row.id, { id: row.id, name: row.name, stage: row.stage, occurredAt: row.occurredAt,
        digest: typeof row.digest === "string" && /^[0-9a-f]{64}$/.test(row.digest) ? row.digest : undefined,
        pending: row.pending === true, state: "unknown" });
    }
    return [...items.values()];
  } catch {
    return [];
  }
}

export function trackUpload(key: string, item: BatchItem, keep: boolean) {
  try {
    const rows = readUploads(key).filter(row => row.id !== item.id);
    if (keep) rows.push(item);
    if (rows.length) sessionStorage.setItem(key, JSON.stringify(rows.map(
      ({ id, name, stage, occurredAt, digest, pending }) => ({ id, name, stage, occurredAt, digest, pending })
    )));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
