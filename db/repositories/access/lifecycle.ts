import type { ObjectKey } from "@contracts/accessLifecycle";
import { getSqliteClient } from "../../../api/queries/connection";

type Target = { owner: number | null; level: string | null; status: string };
type Event = { id: number; action: "deleted" | "restored" | "reopened"; prior: string | null };
type Request = ObjectKey & { applicant: number; status: string; account: string; last: string | null };
type Member = { projectId: number; userId: number; role: string; clearance: number; status: string };

function operations(actor: number) {
  const db = getSqliteClient();
  return {
    ready: db.prepare(`SELECT count(*) FROM sqlite_master WHERE type='table' AND
      name IN ('access_object_events','access_grant_events','access_member_reviews','access_requests')`).pluck().get() === 4,
    role: db.prepare("SELECT role FROM users WHERE id=? AND status='approved' AND must_change_password=0")
      .pluck().get(actor) as string | undefined,
    target({ objectType, objectId }: ObjectKey) {
      return db.prepare(objectType === "customer"
        ? `SELECT p.initial_follower_user_id owner,NULL level,'active' status FROM customer_groups g
            LEFT JOIN customer_master_profiles p ON p.customer_group_id=g.id WHERE g.id=?`
        : "SELECT owner_user_id owner,access_level level,status FROM projects WHERE id=?").get(objectId) as Target | undefined;
    },
    latest({ objectType, objectId }: ObjectKey) {
      return db.prepare(`SELECT id,action,prior_level prior FROM access_object_events
        WHERE object_type=? AND object_id=? ORDER BY id DESC LIMIT 1`).get(objectType, objectId) as Event | undefined;
    },
    record({ objectType, objectId }: ObjectKey, action: Event["action"], prior: string | null) {
      return Number(db.prepare(`INSERT INTO access_object_events(object_type,object_id,action,prior_level,actor_id)
        VALUES (?,?,?,?,?)`).run(objectType, objectId, action, prior, actor).lastInsertRowid);
    },
    request(id: number) {
      return db.prepare(`SELECT r.object_type objectType,r.object_id objectId,r.applicant_id applicant,
        r.status,u.status account,(SELECT action FROM access_grant_events WHERE request_id=r.id ORDER BY id DESC LIMIT 1) last
        FROM access_requests r JOIN users u ON u.id=r.applicant_id
        WHERE r.id=? AND r.processed_at IS NOT NULL AND r.processed_by IS NOT NULL`).get(id) as Request | undefined;
    },
    newerDecision(id: number) {
      return db.prepare(`SELECT 1 FROM access_requests old JOIN access_requests newer
        ON newer.object_type=old.object_type AND newer.object_id=old.object_id AND newer.applicant_id=old.applicant_id
        WHERE old.id=? AND newer.id>old.id AND newer.status IN ('pending','approved')`).get(id);
    },
    grant(id: number, action: "revoked" | "reinstated") {
      db.prepare("INSERT INTO access_grant_events(request_id,action,actor_id) VALUES (?,?,?)").run(id, action, actor);
    },
    suspend({ objectType, objectId }: ObjectKey, deletionId: number) {
      db.prepare(`UPDATE access_requests SET status='cancelled',processed_at=unixepoch(),processed_by=?,
        decision_note='对象已删除' WHERE object_type=? AND object_id=? AND status='pending'`).run(actor, objectType, objectId);
      db.prepare(`INSERT INTO access_grant_events(request_id,action,actor_id)
        SELECT r.id,'suspended',? FROM access_requests r WHERE r.object_type=? AND r.object_id=? AND r.status='approved'
        AND coalesce((SELECT action FROM access_grant_events e WHERE e.request_id=r.id ORDER BY id DESC LIMIT 1),
          'reinstated')='reinstated'`).run(actor, objectType, objectId);
      if (objectType !== "project") return;
      db.prepare(`INSERT INTO access_member_reviews(membership_id,deletion_id)
        SELECT id,? FROM project_members WHERE project_id=? AND left_at IS NULL
        AND user_id<>(SELECT owner_user_id FROM projects WHERE id=?)`).run(deletionId, objectId, objectId);
      db.prepare(`UPDATE project_members SET left_at=unixepoch(),updated_at=unixepoch() WHERE id IN
        (SELECT membership_id FROM access_member_reviews WHERE deletion_id=?)`).run(deletionId);
    },
    setLevel(id: number, level: "internal" | "restricted") {
      db.prepare("UPDATE projects SET access_level=?,version=version+1,updated_at=unixepoch() WHERE id=?").run(level,id);
    },
    member(id: number, deletion: number) {
      return db.prepare(`SELECT m.project_id projectId,m.user_id userId,m.role,m.can_view_confidential clearance,u.status
        FROM access_member_reviews a JOIN project_members m ON a.membership_id=m.id JOIN users u ON u.id=m.user_id
        WHERE a.membership_id=? AND a.deletion_id=? AND a.decision IS NULL AND m.left_at IS NOT NULL
        AND a.deletion_id=(SELECT max(id) FROM access_object_events WHERE object_type='project'
          AND object_id=m.project_id AND action='deleted')`).get(id,deletion) as Member | undefined;
    },
    activeMember(projectId: number, userId: number) {
      return db.prepare("SELECT can_view_confidential FROM project_members WHERE project_id=? AND user_id=? AND left_at IS NULL")
        .pluck().get(projectId,userId) as number | undefined;
    },
    finishMember(id: number, member: Member, restore: boolean, clearance: boolean) {
      if (restore) db.prepare(`INSERT INTO project_members(project_id,user_id,role,can_view_confidential,created_by,joined_at,updated_at)
        VALUES(?,?,?,?,?,unixepoch(),unixepoch())`).run(member.projectId,member.userId,member.role,Number(clearance),actor);
      db.prepare(`UPDATE access_member_reviews SET decision=?,reviewed_by=?,reviewed_at=unixepoch()
        WHERE membership_id=? AND decision IS NULL`).run(restore ? "reinstated" : "removed",actor,id);
    },
  };
}
export type LifecycleStore = ReturnType<typeof operations>;
export function withLifecycle<T>(actor: number, perform: (store: LifecycleStore) => T) {
  return getSqliteClient().transaction(() => perform(operations(actor))).immediate();
}
