import { sql, type SQLWrapper } from "drizzle-orm";

// A record with no lifecycle event is active. Keep this predicate shared by
// the library, the GitHub integration, and its unmatched-event queue.
export function activeLibraryRepository(
  project: number | SQLWrapper,
  id: string | SQLWrapper
) {
  return sql`coalesce((
    SELECT e.action_type FROM project_events e
    WHERE e.project_id=${project} AND e.batch_key='library-recycle:repository:' || ${id}
      AND e.action_type IN ('library.recycled','library.restored','library.purged')
    ORDER BY e.id DESC LIMIT 1
  ), 'library.restored') = 'library.restored'`;
}
