import { getSqliteClient } from "../../../api/queries/connection";
import type { AccessDecision } from "@contracts/accessDecision";

type Review = {
  applicantId: number;
  applicantStatus: string;
  objectType: "customer" | "project";
  objectId: number;
  ownerId: number | null;
  status: string;
  actorRole: string;
  level: string | null;
  hasClearance: number;
};

// Both routing and decision are resolved after taking the SQLite write lock.
export function withPendingDecision<T>(actorId: number, input: AccessDecision,
  decide: (row: Review | undefined, save: () => boolean) => T) {
  const db = getSqliteClient();
  return db.transaction(() => {
    const row = db.prepare(`
      SELECT r.applicant_id AS applicantId, applicant.status AS applicantStatus,
        r.object_type AS objectType, r.object_id AS objectId, r.status, actor.role AS actorRole,
        CASE WHEN r.object_type='customer' THEN profile.initial_follower_user_id ELSE p.owner_user_id END AS ownerId,
        p.access_level AS level, COALESCE(pm.can_view_confidential, 0) AS hasClearance
      FROM access_requests r
      JOIN users applicant ON applicant.id=r.applicant_id
      JOIN users actor ON actor.id=? AND actor.status='approved' AND actor.must_change_password=0
      LEFT JOIN customer_groups g ON r.object_type='customer' AND g.id=r.object_id
      LEFT JOIN customer_master_profiles profile ON profile.customer_group_id=g.id
      LEFT JOIN projects p ON r.object_type='project' AND p.id=r.object_id
        AND p.status IN ('active','on_hold','completed')
      LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=r.applicant_id AND pm.left_at IS NULL
      WHERE r.id=? AND (g.id IS NOT NULL OR p.id IS NOT NULL)
    `).get(actorId, input.requestId) as Review | undefined;
    return decide(row, () => {
      const result = db.prepare(`
        UPDATE access_requests SET status=?, processed_by=?, processed_at=unixepoch(),
          decision_note=?, represented_owner_id=NULL
        WHERE id=? AND status='pending'
      `).run(input.decision, actorId, input.note || null, input.requestId);
      return result.changes === 1;
    });
  }).immediate();
}
