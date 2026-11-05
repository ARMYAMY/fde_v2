type Suggestion = { type: string; candidateKey?: string | null; dependsOnKeys?: string[]; phaseCandidateKey?: string | null; requirementCandidateKeys?: string[] };
/** Diagnose only; never discard references or guess a formal-object match. */
export function missingSuggestionDependencies(payload: Suggestion, available: Array<Pick<Suggestion, "type" | "candidateKey">>): string[] {
  const keys = new Map<string, Array<Pick<Suggestion, "type" | "candidateKey">>>();
  for (const item of available) if (item.candidateKey) keys.set(item.candidateKey, [...(keys.get(item.candidateKey) ?? []), item]);
  const required = new Map<string, string | undefined>((payload.dependsOnKeys ?? []).map(key => [key, undefined]));
  if (payload.phaseCandidateKey) required.set(payload.phaseCandidateKey, "plan_phase");
  for (const key of payload.requirementCandidateKeys ?? []) required.set(key, "requirement");
  return [...required].filter(([key, type]) => {
    const matches = keys.get(key) ?? [];
    return key === payload.candidateKey || matches.length !== 1 || (type != null && matches[0].type !== type);
  }).map(([key]) => key);
}
