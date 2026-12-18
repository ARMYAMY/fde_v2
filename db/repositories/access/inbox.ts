import type { InboxItem, InboxQuery } from "@contracts/accessInbox";
import { getSqliteClient } from "../../../api/queries/connection";
import { requestTargets } from "./targets";

// Global oversight does not add other owners’ tasks to the personal badge.
const filters = {
  pending: `r.status='pending' AND r.applicant_id<>actor.id AND (
    (g.id IS NOT NULL AND (profile.initial_follower_user_id=actor.id
      OR (profile.initial_follower_user_id IS NULL AND actor.role='admin')))
    OR p.owner_user_id=actor.id)`,
  mine: "r.applicant_id=actor.id",
  processed: "(r.processed_by=actor.id OR r.represented_owner_id=actor.id) AND r.processed_at IS NOT NULL",
  all: "actor.role='admin'",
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
    if (view === "all" && !db.prepare(`
      SELECT 1 FROM users WHERE id=? AND role='admin' AND status='approved' AND must_change_password=0
    `).get(actorId)) return null;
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
        COALESCE(NULLIF(represented.display_name,''), represented.username) AS representedOwner,
        owner.id AS ownerId, COALESCE(NULLIF(owner.display_name,''), owner.username) AS ownerName,
        (r.status='pending' AND actor.id<>r.applicant_id AND
          (g.id IS NOT NULL OR p.owner_user_id IS NOT NULL)) AS actionable,
        r.decision_note AS note,
        (g.id IS NOT NULL AND profile.initial_follower_user_id IS NULL AND r.status='pending'
          AND actor.role='admin' AND actor.id<>r.applicant_id) AS requiresReason
      ${requestTargets}
      LEFT JOIN users processor ON processor.id=r.processed_by
      LEFT JOIN users represented ON represented.id=r.represented_owner_id
      LEFT JOIN users owner ON owner.id=COALESCE(profile.initial_follower_user_id,p.owner_user_id)
      WHERE ${filters[view]} ${cursor == null ? "" : "AND r.id < ?"}
      ORDER BY r.id DESC LIMIT ?
    `).all(...(cursor == null ? [actorId, limit + 1] : [actorId, cursor, limit + 1])) as
      Array<Omit<InboxItem, "requiresReason" | "canDecide" | "delegation"> & {
        requiresReason: number; ownerId: number | null; ownerName: string | null; actionable: number;
      }>;
    const items: InboxItem[] = rows.slice(0, limit).map(({ ownerId, ownerName, actionable, ...row }) => {
      const canDecide = actionable === 1 && (view === "pending" || view === "all");
      const delegation = canDecide && view === "all" && ownerId !== null && ownerId !== actorId
        ? { ownerId, name: ownerName || "负责人 #" + ownerId } : null;
      return { ...row, requiresReason: row.requiresReason === 1, canDecide, delegation };
    });
    return { items, total: count, pendingCount: view === "pending" ? count : pendingCount(actorId),
      nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  })();
}
