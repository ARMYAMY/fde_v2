import type { ContractReviewAuthorColor } from "@contracts/quoteContractReview";

type AuthorTone = { dot: string; chip: string; marker: string; border: string };

/** 批注人配色：只做小面积强调，必改红/建议灰/已采纳仍走原语义色。 */
export const AUTHOR_TONE: Record<ContractReviewAuthorColor, AuthorTone> = {
  sky: { dot: "bg-sky-500", chip: "bg-sky-50 text-sky-700 ring-sky-100", marker: "bg-sky-100 text-sky-700 ring-sky-200", border: "border-l-sky-300" },
  amber: { dot: "bg-amber-500", chip: "bg-amber-50 text-amber-700 ring-amber-100", marker: "bg-amber-100 text-amber-700 ring-amber-200", border: "border-l-amber-300" },
  violet: { dot: "bg-violet-500", chip: "bg-violet-50 text-violet-700 ring-violet-100", marker: "bg-violet-100 text-violet-700 ring-violet-200", border: "border-l-violet-300" },
  emerald: { dot: "bg-emerald-500", chip: "bg-emerald-50 text-emerald-700 ring-emerald-100", marker: "bg-emerald-100 text-emerald-700 ring-emerald-200", border: "border-l-emerald-300" },
  teal: { dot: "bg-teal-500", chip: "bg-teal-50 text-teal-700 ring-teal-100", marker: "bg-teal-100 text-teal-700 ring-teal-200", border: "border-l-teal-300" },
  indigo: { dot: "bg-indigo-500", chip: "bg-indigo-50 text-indigo-700 ring-indigo-100", marker: "bg-indigo-100 text-indigo-700 ring-indigo-200", border: "border-l-indigo-300" },
};

const NEUTRAL_TONE: AuthorTone = {
  dot: "bg-zinc-400",
  chip: "bg-zinc-50 text-zinc-500 ring-zinc-200",
  marker: "bg-zinc-200 text-zinc-700 ring-zinc-200",
  border: "border-l-zinc-300",
};

export function authorTone(colorKey?: ContractReviewAuthorColor | string | null): AuthorTone {
  return colorKey && colorKey in AUTHOR_TONE ? AUTHOR_TONE[colorKey as ContractReviewAuthorColor] : NEUTRAL_TONE;
}
