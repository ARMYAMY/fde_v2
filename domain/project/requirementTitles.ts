/** Shared exact-name comparison: trim only, preserving case and internal whitespace. */
export const normalizeProjectTitle = (title: string) => title.trim();

/** The caller supplies requirements from one project, across all its stages. */
export function duplicateRequirementCodes(
  requirements: ReadonlyArray<{ id: number; code: string; title: string }>,
  title: string,
  excludeRequirementId?: number
): string[] {
  const name = normalizeProjectTitle(title);
  return requirements
    .filter(row => row.id !== excludeRequirementId && normalizeProjectTitle(row.title) === name)
    .sort((a, b) => a.id - b.id)
    .map(row => row.code);
}
