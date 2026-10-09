/**
 * Destructive smoke test for an isolated database copy only.
 * Refuses to run unless WORKSPACE_SMOKE_CONFIRM=isolated-copy.
 */
import { eq, sql } from "drizzle-orm";

if (process.env.WORKSPACE_SMOKE_CONFIRM !== "isolated-copy") {
  throw new Error("Refusing to run: set WORKSPACE_SMOKE_CONFIRM=isolated-copy");
}
if (!process.env.DATABASE_PATH) {
  throw new Error("DATABASE_PATH must point to an isolated database copy");
}
process.env.FEATURE_PROJECT_SPACE = "true";
process.env.FEATURE_LEGACY_ASSIGNMENT = "true";
process.env.APP_SECRET ||= "workspace-smoke-test-secret-2026-not-for-production";

const [{ appRouter }, { getDb }, schema] = await Promise.all([
  import("../router"),
  import("../queries/connection"),
  import("@db/schema"),
]);

const db = getDb();
const source = await db
  .select({ visitId: schema.customers.id, customerGroupId: schema.customers.customerGroupId })
  .from(schema.customers)
  .where(sql`${schema.customers.customerGroupId} IS NOT NULL`)
  .limit(1);
if (!source[0]?.customerGroupId) throw new Error("Smoke test requires one customer visit with a group");

const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
const owner = await db
  .insert(schema.users)
  .values({
    username: `phase1-owner-${suffix}`,
    passwordHash: "smoke-test-no-login",
    displayName: "Phase 1 Owner",
    status: "approved",
    role: "user",
  })
  .returning({ id: schema.users.id, username: schema.users.username, displayName: schema.users.displayName })
  .get();
const observer = await db
  .insert(schema.users)
  .values({
    username: `phase1-observer-${suffix}`,
    passwordHash: "smoke-test-no-login",
    displayName: "Phase 1 Observer",
    status: "approved",
    role: "user",
  })
  .returning({ id: schema.users.id, username: schema.users.username, displayName: schema.users.displayName })
  .get();

function caller(user: { id: number; username: string; displayName: string | null }) {
  return appRouter.createCaller({
    req: new Request("http://workspace-smoke.local"),
    resHeaders: new Headers(),
    user: { ...user, role: "user" },
  });
}

const ownerCaller = caller(owner);
const observerCaller = caller(observer);
const project = await ownerCaller.project.create({
  customerGroupId: source[0].customerGroupId,
  name: `Phase 1 Smoke ${suffix}`,
  businessType: "opportunity",
  ownerUserId: owner.id,
  objective: "Validate the isolated Workspace foundation",
  accessLevel: "restricted",
  riskLevel: "low",
});

const ownerList = await ownerCaller.project.list({ limit: 30 });
if (!ownerList.items.some((item) => item.id === project.id)) {
  throw new Error("Owner cannot see the newly created restricted project");
}
const observerListBefore = await observerCaller.project.list({ limit: 30 });
if (observerListBefore.items.some((item) => item.id === project.id)) {
  throw new Error("Non-member can see a restricted project");
}
let forbiddenBeforeMembership = false;
try {
  await observerCaller.project.get({ projectId: project.id });
} catch (error) {
  forbiddenBeforeMembership = error instanceof Error && error.message.includes("无权访问");
}
if (!forbiddenBeforeMembership) throw new Error("Restricted project detail did not reject a non-member");

const added = await ownerCaller.project.addMember({
  projectId: project.id,
  userId: observer.id,
  role: "observer",
  canViewConfidential: false,
  expectedProjectVersion: project.version,
});
const observerDetail = await observerCaller.project.get({ projectId: project.id });
if (observerDetail.abilities.canEdit) throw new Error("Observer unexpectedly received edit permission");

const updated = await ownerCaller.project.update({
  projectId: project.id,
  expectedVersion: added.projectVersion,
  name: `${project.name} Updated`,
  objective: "Validated optimistic locking and project memory revision",
});
let staleWriteRejected = false;
try {
  await ownerCaller.project.update({
    projectId: project.id,
    expectedVersion: added.projectVersion,
    name: "This stale write must not win",
  });
} catch (error) {
  staleWriteRejected = error instanceof Error && error.message.includes("其他人更新");
}
if (!staleWriteRejected) throw new Error("Stale project write was not rejected");

const linked = await ownerCaller.legacyRecords.confirmAssignment({
  sourceType: "visit",
  sourceId: source[0].visitId,
  projectId: project.id,
  expectedProjectVersion: updated.version,
});
const overview = await ownerCaller.project.getOverview({ projectId: project.id });
const outboxCount = await db
  .select({ count: sql<number>`count(*)` })
  .from(schema.domainOutbox)
  .where(eq(schema.domainOutbox.aggregateId, project.id));
const linkCount = await db
  .select({ count: sql<number>`count(*)` })
  .from(schema.projectSourceLinks)
  .where(eq(schema.projectSourceLinks.projectId, project.id));

console.log(
  JSON.stringify({
    success: true,
    projectId: project.id,
    finalProjectVersion: linked.projectVersion,
    memoryRevision: overview.project.memoryRevision,
    members: overview.members.length,
    sourceLinks: linkCount[0]?.count ?? 0,
    outboxEvents: outboxCount[0]?.count ?? 0,
    restrictedVisibilityVerified: true,
    observerReadOnlyVerified: true,
    staleWriteRejected,
  })
);
