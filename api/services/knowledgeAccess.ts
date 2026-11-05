import type { VisitActor } from "./visitAccessPolicy";

/** Live-source authorization. Internal SQL aliases only; request values stay bound.
 * rawVisit mirrors canReadRawDataFor: administrator, creator, or assigned group role.
 */
export function knowledgeAccess(actor: VisitActor) {
  if (!Number.isSafeInteger(actor.id) || actor.id <= 0) throw new Error("Invalid knowledge actor");
  const bindings = { knowledgeActorId: actor.id, knowledgeAdmin: actor.role === "admin" ? 1 : 0 };
  function project(projectId: string): string {
    return `(${projectId} IS NULL OR EXISTS (SELECT 1 FROM projects kp
      WHERE kp.id = ${projectId} AND (@knowledgeAdmin = 1 OR kp.access_level = 'internal'
        OR EXISTS (SELECT 1 FROM project_members km WHERE km.project_id = kp.id
          AND km.user_id = @knowledgeActorId AND km.left_at IS NULL
          AND (kp.access_level = 'restricted' OR (kp.access_level = 'confidential'
            AND (km.role = 'owner' OR km.can_view_confidential = 1)))))))`;
  }
  function linked(sourceType: string, sourceId: string): string {
    return `(NOT EXISTS (SELECT 1 FROM project_source_links kl WHERE kl.source_type = '${sourceType}' AND kl.source_id = ${sourceId})
      OR EXISTS (SELECT 1 FROM project_source_links kl WHERE kl.source_type = '${sourceType}'
        AND kl.source_id = ${sourceId} AND ${project("kl.project_id")}))`;
  }
  function visit(alias: string): string { return linked("visit", `${alias}.id`); }
  function rawVisit(alias: string): string {
    return `(@knowledgeAdmin = 1 OR ${alias}.user_id = @knowledgeActorId OR EXISTS
      (SELECT 1 FROM group_role_assignments kr WHERE kr.customer_group_id = ${alias}.customer_group_id AND kr.user_id = @knowledgeActorId))`;
  }
  function task(alias: string): string {
    return `${project(`${alias}.project_id`)} AND ${linked("action_item", `${alias}.id`)}
      AND EXISTS (SELECT 1 FROM customers kc WHERE kc.id = ${alias}.source_visit_id AND ${visit("kc")})`;
  }
  function milestone(alias: string): string {
    return `${project(`${alias}.project_id`)} AND ${linked("milestone", `${alias}.id`)}
      AND EXISTS (SELECT 1 FROM customers kc WHERE kc.id = ${alias}.customer_id AND ${visit("kc")})`;
  }
  const tables = [
    ["transcript", "transcripts"], ["visit_summary", "visit_summaries"],
    ["pain_point", "pain_points"], ["faq", "faq_items"], ["talk_track", "talk_tracks"],
    ["risk", "risk_items"], ["ai_opportunity", "ai_opportunities"],
    ["stakeholder", "stakeholders"], ["weekly_progress", "weekly_progress"], ["milestone", "milestones"],
  ];
  const branches = tables.map(([kind, table]) => {
    const extra = kind === "transcript" ? `AND ${rawVisit("kc")}`
      : kind === "visit_summary" ? "AND ks.is_current = 1 AND ks.stale = 0 AND ks.status = 'done'"
      : ["weekly_progress", "milestone"].includes(kind) ? `AND ${project("ks.project_id")}` : "";
    return `(k.source_type = '${kind}' AND EXISTS (SELECT 1 FROM ${table} ks JOIN customers kc ON kc.id = ks.customer_id
      WHERE ks.id = k.source_id AND kc.id = k.customer_id AND kc.customer_group_id IS k.customer_group_id
      AND ${visit("kc")} AND ${linked(kind, "ks.id")} ${extra}))`;
  });
  const chunk = `(${[
    `(k.source_type = 'customer_profile' AND EXISTS (SELECT 1 FROM customers kc WHERE kc.id = k.source_id
      AND kc.id = k.customer_id AND kc.customer_group_id IS k.customer_group_id AND ${visit("kc")}))`,
    ...branches,
    `(k.source_type = 'action_item' AND EXISTS (SELECT 1 FROM action_items ka WHERE ka.id = k.source_id
      AND ka.source_visit_id = k.customer_id AND ka.customer_group_id IS k.customer_group_id AND ${task("ka")}))`,
  ].join(" OR ")})`;
  return { bindings, project, visit, task, milestone, chunk };
}
