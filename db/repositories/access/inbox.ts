import type { InboxItem, InboxQuery } from "@contracts/accessInbox";
import { getSqliteClient } from "../../../api/queries/connection";
import { requestTargets } from "./targets";

// Only the live customer/project owner receives a task. No global admin inbox here.
const filters = {
  pending: `r.status='pending' AND r.applicant_id<>actor.id AND (
    (g.id IS NOT NULL AND (profile.initial_follower_user_id=actor.id
      OR (profile.initial_follower_user_id IS NULL AND actor.role='admin')))
    OR p.owner_user_id=actor.id)`,
  mine: "r.applicant_id=actor.id",
  processed: "r.processed_by=actor.id AND r.processed_at IS NOT NULL",
} as const;

function total(actorId: number, view: InboxQuery["view"]) {
  return getSqliteClient().prepare(`SELECT count(*) ${requestTargets} WHERE ${filters[view]}`)
    .pluck().get(actorId) as number;
}

export function pendingCount(actorId: number) {
  return total(actorId, "pending");
}

export function readInbox(actorId: number, input: InboxQuery) {
  const db = getSqliteClient();
  return db.transaction(() => {
    const { view, cursor, limit } = input;
    const count = total(actorId, view);
    // History remains visible to its participants but never reveals a now-hidden project name.
    const rows = db.prepare(`
      SELECT r.id, r.object_type AS objectType, r.object_id AS objectId,
        CASE WHEN g.id IS NOT NULL THEN g.name
          WHEN p.owner_user_id=actor.id OR actor.role='admin' OR p.access_level='internal'
            OR (r.applicant_id=actor.id AND p.access_level='restricted') THEN p.name
          ELSE NULL END AS name,
        COALESCE(NULLIF(applicant.display_name,''), applicant.username) AS applicant,
        r.reason, r.status, r.created_at AS createdAt, r.processed_at AS processedAt,
        COALESCE(NULLIF(processor.display_name,''), processor.username) AS processor,
        r.decision_note AS note,
        (g.id IS NOT NULL AND profile.initial_follower_user_id IS NULL AND r.status='pending'
          AND actor.role='admin' AND actor.id<>r.applicant_id) AS requiresReason
      ${requestTargets}
      LEFT JOIN users processor ON processor.id=r.processed_by
      WHERE ${filters[view]} ${cursor == null ? "" : "AND r.id < ?"}
      ORDER BY r.id DESC LIMIT ?
    `).all(...(cursor == null ? [actorId, limit + 1] : [actorId, cursor, limit + 1])) as
      Array<Omit<InboxItem, "requiresReason"> & { requiresReason: number }>;
    const items: InboxItem[] = rows.slice(0, limit).map(row => ({ ...row, requiresReason: row.requiresReason === 1 }));
    return { items, total: count, pendingCount: view === "pending" ? count : pendingCount(actorId),
      nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  })();
}
