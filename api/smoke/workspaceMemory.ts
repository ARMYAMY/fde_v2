/** Destructive phase 2A smoke test for an isolated database copy only. */
import { eq, sql } from "drizzle-orm";

if (process.env.WORKSPACE_SMOKE_CONFIRM !== "isolated-copy")
  throw new Error(
    "Refusing to run without WORKSPACE_SMOKE_CONFIRM=isolated-copy"
  );
if (!process.env.DATABASE_PATH)
  throw new Error("DATABASE_PATH must point to an isolated database copy");
process.env.FEATURE_PROJECT_SPACE = "true";
process.env.FEATURE_PROJECT_MEMORY_WRITE = "true";
process.env.FEATURE_LEGACY_ASSIGNMENT = "false";
process.env.APP_SECRET ||= "workspace-memory-smoke-secret-2026-not-production";

const [{ appRouter }, { getDb }, schema] = await Promise.all([
  import("../router"),
  import("../queries/connection"),
  import("@db/schema"),
]);
const db = getDb();
const group = await db
  .select({ id: schema.customerGroups.id })
  .from(schema.customerGroups)
  .limit(1);
if (!group[0]) throw new Error("Smoke test requires one customer group");
const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
async function makeUser(name: string, role = "user") {
  return db
    .insert(schema.users)
    .values({
      username: `${name}-${suffix}`,
      passwordHash: "smoke-no-login",
      displayName: name,
      status: "approved",
      role,
    })
    .returning({
      id: schema.users.id,
      username: schema.users.username,
      displayName: schema.users.displayName,
      role: schema.users.role,
    })
    .get();
}
const owner = await makeUser("Phase2 Owner");
const member = await makeUser("Phase2 Member");
const viewer = await makeUser("Phase2 Viewer");
function caller(user: typeof owner) {
  return appRouter.createCaller({
    req: new Request("http://memory-smoke.local"),
    resHeaders: new Headers(),
    user,
  });
}
const ownerCaller = caller(owner);
const memberCaller = caller(member);
const viewerCaller = caller(viewer);
let project = await ownerCaller.project.create({
  customerGroupId: group[0].id,
  name: `Phase 2A Smoke ${suffix}`,
  businessType: "project",
  ownerUserId: owner.id,
  objective: "Validate manual project memory",
  accessLevel: "internal",
  riskLevel: "low",
});
const membership = await ownerCaller.project.addMember({
  projectId: project.id,
  userId: member.id,
  role: "fde",
  canViewConfidential: false,
  expectedProjectVersion: project.version,
});
project = { ...project, version: membership.projectVersion };

const source = await memberCaller.projectMemory.createTextSource({
  projectId: project.id,
  sourceType: "meeting",
  title: "试点会议纪要",
  summary: "只用于隔离副本验证",
  contentText: "客户确认准确性优先，不允许推测缺失字段。",
  occurredAt: new Date(),
  expectedProjectVersion: project.version,
});
let overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
const viewerSources = await viewerCaller.projectMemory.listSources({
  projectId: project.id,
  includeArchived: false,
});
if (viewerSources.canReadRaw || viewerSources.items[0]?.contentText)
  throw new Error("Internal non-member received raw source text");
const memberSources = await memberCaller.projectMemory.listSources({
  projectId: project.id,
  includeArchived: false,
});
if (
  !memberSources.canReadRaw ||
  memberSources.items[0]?.contentText !==
    "客户确认准确性优先，不允许推测缺失字段。"
)
  throw new Error("Project member cannot read source text");

const requirement = await memberCaller.requirement.create({
  projectId: project.id,
  title: "缺失字段保持为空",
  customerStatement: "未出现的字段留空",
  businessValue: "避免模型编造",
  priority: "high",
  ownerUserId: owner.id,
  expectedProjectVersion: project.version,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
await memberCaller.requirement.linkSource({
  requirementId: requirement.id,
  sourceDocumentId: source.id,
  expectedProjectVersion: project.version,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
await ownerCaller.requirement.confirm({
  requirementId: requirement.id,
  expectedVersion: requirement.version,
  expectedProjectVersion: project.version,
  confirmationNote: null,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;

const firstDecision = await memberCaller.decision.create({
  projectId: project.id,
  title: "返回结构化JSON",
  background: "邮件格式多样",
  problem: "人工复制易出错",
  finalChoice: "按约定字段返回JSON",
  rationale: "便于下游系统稳定处理",
  expectedProjectVersion: project.version,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
await memberCaller.decision.linkSource({
  decisionId: firstDecision.id,
  sourceDocumentId: source.id,
  expectedProjectVersion: project.version,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
await ownerCaller.decision.confirm({
  decisionId: firstDecision.id,
  expectedVersion: firstDecision.version,
  expectedProjectVersion: project.version,
  confirmationNote: null,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
const replacement = await memberCaller.decision.create({
  projectId: project.id,
  title: "返回版本化JSON",
  background: "字段定义可能迭代",
  problem: "需要兼容变化",
  finalChoice: "JSON增加结构版本",
  rationale: "保证前后兼容",
  expectedProjectVersion: project.version,
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
await ownerCaller.decision.confirm({
  decisionId: replacement.id,
  expectedVersion: replacement.version,
  expectedProjectVersion: project.version,
  confirmationNote: "负责人基于试点约定确认",
});
overview = await ownerCaller.project.getOverview({ projectId: project.id });
project = overview.project;
await ownerCaller.decision.supersede({
  decisionId: firstDecision.id,
  replacementDecisionId: replacement.id,
  expectedVersion: firstDecision.version + 1,
  replacementExpectedVersion: replacement.version + 1,
  expectedProjectVersion: project.version,
  reason: "增加显式结构版本便于长期维护",
});

const [events, audits, outbox, finalFirst] = await Promise.all([
  db
    .select({ n: sql<number>`count(*)` })
    .from(schema.projectEvents)
    .where(eq(schema.projectEvents.projectId, project.id)),
  db
    .select({ n: sql<number>`count(*)` })
    .from(schema.auditLogs)
    .where(
      sql`${schema.auditLogs.entityType} IN ('source_document','requirement','decision')`
    ),
  db
    .select({ n: sql<number>`count(*)` })
    .from(schema.domainOutbox)
    .where(
      sql`${schema.domainOutbox.payloadJson} LIKE ${`%\"projectId\":${project.id}%`}`
    ),
  db
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, firstDecision.id))
    .limit(1),
]);
if (
  finalFirst[0]?.status !== "superseded" ||
  finalFirst[0]?.supersededByDecisionId !== replacement.id
)
  throw new Error("Decision replacement chain is incomplete");
console.log(
  JSON.stringify({
    success: true,
    projectId: project.id,
    sourceId: source.id,
    requirementId: requirement.id,
    replacementDecisionId: replacement.id,
    eventCount: events[0]?.n ?? 0,
    auditCount: audits[0]?.n ?? 0,
    outboxCount: outbox[0]?.n ?? 0,
    rawDataBoundaryVerified: true,
    replacementChainVerified: true,
  })
);
