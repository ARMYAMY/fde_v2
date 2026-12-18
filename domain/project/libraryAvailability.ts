/** Shared by ordinary preview/download. Legacy archives and recycled records are both unavailable. */
export function isLibrarySourceActive(source: { archivedAt: Date | null }) {
  return source.archivedAt === null;
}
