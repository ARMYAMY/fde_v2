import { PencilLine } from "lucide-react";

/** The editor supplies the effective limit, including the shorter status-change note. */
export function RiskTextLimit({ value, limit }: { value: string; limit: number }) {
  const length = value.trim().length;
  if (length < limit * 0.9) return null;
  return (
    <small aria-live="polite" className={length > limit ? "text-red-600" : "text-zinc-500"}>
      {length}/{limit} 字{length > limit && "，已超限"}
    </small>
  );
}

export function RiskDraftMark() {
  return (
    <span role="img" aria-label="草稿未保存" title="草稿未保存" className="inline-flex items-center text-amber-700">
      <PencilLine size={14} aria-hidden="true" />
    </span>
  );
}
