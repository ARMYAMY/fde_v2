/** The caller supplies requirements from one project, across all its stages. */
export function duplicateRequirementCodes(
  requirements: ReadonlyArray<{ id: number; code: string; title: string }>,
  title: string,
  excludeRequirementId?: number
): string[] {
  const name = title.trim();
  return requirements
    .filter(row => row.id !== excludeRequirementId && row.title.trim() === name)
    .sort((a, b) => a.id - b.id)
    .map(row => row.code);
}
