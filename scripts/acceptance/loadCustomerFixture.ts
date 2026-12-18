import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { assertTestEnvironment } from "../../tests/support/environment";
import { customerFixture as fixture } from "./customerFixture";

export type CustomerFixtureTarget = { databasePath: string; runId: string; username: string };
export type CustomerFixtureIds = {
  emptyGroupId: number; groupId: number; savedVisitId: number; pendingVisitId: number; projectId: number;
};
type FixtureActor = { id: number; username: string; displayName: string | null; role: string;
  status: string; mustChangePassword: number };

export function assertCustomerFixtureTarget(target: CustomerFixtureTarget) {
  const safe = assertTestEnvironment(process.env, process.cwd());
  if (!path.isAbsolute(target.databasePath) || target.databasePath !== safe.databasePath ||
      target.runId !== process.env.FDE_TEST_RUN_ID || !target.username?.trim() ||
      !fs.existsSync(safe.databasePath) || process.env.FEATURE_PROJECT_SPACE !== "true") {
    throw Error("FIXTURE_TARGET_REFUSED: explicitly confirm the existing guarded database, run ID and account");
  }
  return safe;
}

function inspectFixtureState(sqlite: Database.Database, username: string) {
  const actor = sqlite.prepare("SELECT id, username, display_name AS displayName, role, status, must_change_password AS mustChangePassword FROM users WHERE username = ?")
    .get(username) as FixtureActor | undefined;
  if (!actor || actor.status !== "approved" || actor.mustChangePassword) {
    throw Error("FIXTURE_ACCOUNT_REFUSED: use an existing approved account without a password-change restriction");
  }
  if (sqlite.prepare("SELECT 1 FROM customers WHERE customer_group_id IS NULL LIMIT 1").get()) {
    throw Error("FIXTURE_TARGET_REFUSED: unlinked legacy visits would trigger a non-fixture backfill");
  }
  const hasReceipts = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fde_acceptance_fixtures'").get();
  const prior = hasReceipts ? sqlite.prepare("SELECT * FROM fde_acceptance_fixtures WHERE fixture_key = ?").get(fixture.key) as
    { definition: string; actor_id: number; ids_json: string; snapshot: string } | undefined : undefined;
  if (prior) {
    const ids = JSON.parse(prior.ids_json) as CustomerFixtureIds;
    if (prior.definition !== JSON.stringify(fixture) || prior.actor_id !== actor.id || prior.snapshot !== snapshot(sqlite, ids)) {
      throw Error("FIXTURE_CONFLICT: the saved example or definition changed; existing values were preserved");
    }
    return { actor, ids };
  }
  if (sqlite.prepare("SELECT 1 FROM customer_groups WHERE name IN (?, ?) OR normalized_name IN (?, ?)")
    .get(fixture.emptyName, fixture.name, fixture.emptyName.toLowerCase(), fixture.name.toLowerCase()) ||
      sqlite.prepare("SELECT 1 FROM customers WHERE slug IN (?, ?) OR name IN (?, ?)")
        .get(fixture.savedSlug, `visit-material-${actor.id}-${fixture.submissionId}`, fixture.emptyName, fixture.name) ||
      sqlite.prepare("SELECT 1 FROM projects WHERE name = ?").get(fixture.projectName)) {
    throw Error("FIXTURE_CONFLICT: reserved identities already exist without this fixture receipt");
  }
  return { actor, ids: null };
}

// Managed customer collections and the project's own record/history, not all project features.
function snapshot(sqlite: Database.Database, ids: CustomerFixtureIds) {
  const { emptyGroupId, groupId, savedVisitId, pendingVisitId, projectId } = ids;
  const groups = [emptyGroupId, groupId];
  const visits = [savedVisitId, pendingVisitId];
  const scopes: Array<[string, string, number[]]> = [
    ["customer_groups", "id IN (?, ?)", groups],
    ["customer_master_profiles", "customer_group_id IN (?, ?)", groups],
    ["group_role_assignments", "customer_group_id IN (?, ?)", groups],
    ["customers", "customer_group_id IN (?, ?) OR id IN (?, ?)", [...groups, ...visits]],
    ["transcripts", "customer_id IN (?, ?)", visits],
    ["talk_tracks", "customer_id IN (?, ?)", visits],
    ...["poc_scenarios", "pain_points", "ai_opportunities", "faq_items", "risk_items", "stakeholders",
      "open_questions", "weekly_progress", "visit_summaries"].map(table =>
      [table, "customer_id IN (?, ?)", visits] as [string, string, number[]]),
    ["customer_visit_materials", "visit_id IN (?, ?)", visits],
    ["projects", "customer_group_id IN (?, ?) OR id = ?", [...groups, projectId]],
    ["project_members", "project_id = ?", [projectId]],
    ["project_state_history", "project_id = ?", [projectId]],
    ["project_events", "project_id = ?", [projectId]],
    ["audit_logs", "entity_type = 'project' AND entity_id = ?", [projectId]],
    ["domain_outbox", "aggregate_type = 'project' AND aggregate_id = ?", [projectId]],
  ];
  return JSON.stringify(scopes.map(([table, where, args]) => [table,
    sqlite.prepare(`SELECT * FROM "${table}" WHERE ${where} ORDER BY rowid`).all(...args)]));
}

/** Standalone fixture process only: never call this within a running app/Worker. */
export async function loadCustomerFixture(target: CustomerFixtureTarget) {
  assertCustomerFixtureTarget(target); // No app/dotenv/database imports before the guard.
  // Connection initialization has legacy self-healing. Refuse inputs it would rewrite.
  const [{ default: NativeDatabase }, schema, { getTableColumns }] = await Promise.all([
    import("better-sqlite3"), import("../../db/schema"), import("drizzle-orm"),
  ]);
  const inspection = new NativeDatabase(target.databasePath, { readonly: true, fileMustExist: true });
  try {
    for (const [name, table] of [["users", schema.users], ["fde_staff", schema.fdeStaff],
      ["fde_staff_projects", schema.fdeStaffProjects]] as const) {
      const columns = new Set((inspection.pragma(`table_info(${name})`) as { name: string }[]).map(row => row.name));
      if (Object.values(getTableColumns(table)).some(column => !columns.has(column.name))) {
        throw Error("FIXTURE_TARGET_REFUSED: use a current initialized synthetic schema");
      }
    }
    if (inspection.prepare(`SELECT 1 FROM users WHERE created_at > 100000000000 OR updated_at > 100000000000
      OR source IS NULL OR (github_id IS NOT NULL AND source = 'local') LIMIT 1`).get()) {
      throw Error("FIXTURE_TARGET_REFUSED: legacy users would trigger a non-fixture repair");
    }
    inspectFixtureState(inspection, target.username);
  } finally { inspection.close(); }
  const [{ appRouter }, { getSqliteClient }, { env }] = await Promise.all([
    import("../../api/router"), import("../../api/queries/connection"), import("../../api/lib/env"),
  ]);
  if (env.visitAiAnalysisEnabled || env.featureProjectMemoryWorker || env.featureProjectGithubSync ||
      !env.featureProjectSpace) throw Error("FIXTURE_TARGET_REFUSED: disable Workers/AI and enable project space");
  const sqlite = getSqliteClient();
  // Verify the actual singleton, not just an environment variable changed after import.
  if (path.resolve(sqlite.name) !== target.databasePath || sqlite.inTransaction) {
    throw Error("FIXTURE_TARGET_REFUSED: database connection mismatch or existing transaction");
  }
  // Use an explicit outer transaction: better-sqlite3 transactions cannot await a Promise.
  // Nested synchronous service transactions use savepoints on this same connection.
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    // Recheck under the write lock; the preflight above also guarantees pure refusals.
    const { actor, ids: priorIds } = inspectFixtureState(sqlite, target.username);
    sqlite.exec(`CREATE TABLE IF NOT EXISTS fde_acceptance_fixtures (
      fixture_key TEXT PRIMARY KEY, definition TEXT NOT NULL, actor_id INTEGER NOT NULL,
      ids_json TEXT NOT NULL, snapshot TEXT NOT NULL
    )`);
    if (priorIds) {
      sqlite.exec("COMMIT");
      return { ...priorIds, reused: true };
    }
    const api = appRouter.createCaller({ req: new Request("http://fixture.invalid"), resHeaders: new Headers(), user: actor });
    const empty = await api.customerGroup.createMaster({ name: fixture.emptyName, industry: fixture.industry });
    const master = await api.customerGroup.createMaster({ name: fixture.name, industry: fixture.industry });
    if (empty.existed || master.existed) throw Error("FIXTURE_CONFLICT: customer identity already exists");
    const saved = await api.customer.createFromPack({
      name: fixture.name, slug: fixture.savedSlug, industry: fixture.industry, customerGroupId: master.id,
      summary: fixture.summary, visitNumber: 1, visitAt: fixture.savedVisitAt, visitPurpose: "核对巡检台账范围",
      data: { talk_tracks: [{ scene: "首次沟通", script: fixture.script }] },
      transcriptText: fixture.oldOriginal, transcriptSource: "paste",
    });
    const pending = await api.customer.saveVisitMaterials({
      submissionId: fixture.submissionId, customerGroupId: master.id, visitNumber: 2,
      visitAt: fixture.pendingVisitAt, visitPurpose: "核对两份合成样表", participants: fixture.participants,
      content: fixture.pendingOriginal,
    });
    const project = await api.project.create({
      customerGroupId: master.id, name: fixture.projectName, ownerUserId: actor.id,
      businessType: "project", accessLevel: "restricted", riskLevel: "low",
      objective: "仅用于合成验收：核对字段范围，不代表已确认入档或真实交付。",
    });
    const ids: CustomerFixtureIds = { emptyGroupId: empty.id, groupId: master.id,
      savedVisitId: saved.customerId, pendingVisitId: pending.visitId, projectId: project.id };
    sqlite.prepare("INSERT INTO fde_acceptance_fixtures VALUES (?, ?, ?, ?, ?)")
      .run(fixture.key, JSON.stringify(fixture), actor.id, JSON.stringify(ids), snapshot(sqlite, ids));
    sqlite.exec("COMMIT");
    return { ...ids, reused: false };
  } catch (error) {
    if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [databasePath, runId, username, ...extra] = process.argv.slice(2);
  try {
    if (!databasePath || !runId || !username || extra.length) {
      throw Error("Usage: loadCustomerFixture.ts <absolute guarded database> <run UUID> <existing username>");
    }
    console.log(JSON.stringify(await loadCustomerFixture({ databasePath, runId, username })));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Fixture loading failed");
    process.exitCode = 1;
  }
}
