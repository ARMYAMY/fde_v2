/** Destructive project-plan smoke test for an isolated database copy only. */
if (process.env.WORKSPACE_SMOKE_CONFIRM !== "isolated-copy") throw new Error("Refusing to run without WORKSPACE_SMOKE_CONFIRM=isolated-copy");
if (!process.env.DATABASE_PATH) throw new Error("DATABASE_PATH must point to an isolated database copy");
process.env.FEATURE_PROJECT_SPACE = "true";
process.env.FEATURE_PROJECT_MEMORY_WRITE = "true";
process.env.FEATURE_PROJECT_PLAN = "true";
process.env.APP_SECRET ||= "workspace-plan-smoke-secret-2026-not-production";

const [{ appRouter }, { getDb }, schema] = await Promise.all([
  import("../router"),
  import("../queries/connection"),
  import("@db/schema"),
]);
const db = getDb();
const group = await db.select({ id: schema.customerGroups.id }).from(schema.customerGroups).limit(1);
if (!group[0]) throw new Error("Smoke test requires one customer group");
const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
async function makeUser(name: string, role = "user") {
  return db.insert(schema.users).values({ username: `${name}-${suffix}`, passwordHash: "smoke-no-login", displayName: name, status: "approved", role }).returning({ id: schema.users.id, username: schema.users.username, displayName: schema.users.displayName, role: schema.users.role }).get();
}
const owner = await makeUser("Plan Owner");
const member = await makeUser("Plan Member");
const outsider = await makeUser("Plan Viewer");
function caller(user: typeof owner) { return appRouter.createCaller({ req: new Request("http://plan-smoke.local"), resHeaders: new Headers(), user }); }
const ownerCaller = caller(owner);
const memberCaller = caller(member);
const outsiderCaller = caller(outsider);

let project = await ownerCaller.project.create({ customerGroupId: group[0].id, name: `Plan Smoke ${suffix}`, businessType: "project", ownerUserId: owner.id, objective: "Validate project execution plan", accessLevel: "internal", riskLevel: "low" });
const membership = await ownerCaller.project.addMember({ projectId: project.id, userId: member.id, role: "developer", canViewConfidential: false, expectedProjectVersion: project.version });
project = { ...project, version: membership.projectVersion };

const requirement = await memberCaller.requirement.create({ projectId: project.id, expectedProjectVersion: project.version, title: "附件内容提取", customerStatement: "支持PDF附件", businessValue: "减少人工录入", priority: "high", ownerUserId: member.id });
project = (await ownerCaller.project.getOverview({ projectId: project.id })).project;
await ownerCaller.requirement.confirm({ requirementId: requirement.id, expectedVersion: requirement.version, expectedProjectVersion: project.version, confirmationNote: "隔离副本验证" });
project = (await ownerCaller.project.getOverview({ projectId: project.id })).project;

const phase = await memberCaller.projectPlan.createPhase({ projectId: project.id, expectedProjectVersion: project.version, title: "POC开发", plannedStartDate: "2026-10-12", plannedEndDate: "2026-10-20", expectedOutcome: "完成首轮可运行版本" });
project = (await ownerCaller.project.getOverview({ projectId: project.id })).project;
const tasks = await memberCaller.projectPlan.createTasks({ projectId: project.id, phaseId: phase.id, expectedProjectVersion: project.version, tasks: [{ title: "开发PDF解析模块", ownerUserId: member.id, priority: "high", plannedStartDate: "2026-10-12", plannedEndDate: "2026-10-18", expectedOutcome: "PDF字段可稳定提取", requirementIds: [requirement.id] }] });
project = (await ownerCaller.project.getOverview({ projectId: project.id })).project;

const outsiderPlan = await outsiderCaller.projectPlan.list({ projectId: project.id });
if (outsiderPlan.phases[0]?.tasks[0]?.id !== tasks[0].id) throw new Error("Internal viewer cannot read project plan");
let denied = false;
try {
  await outsiderCaller.projectPlan.changeTaskStatus({ taskId: tasks[0].id, status: "done", expectedVersion: tasks[0].version, expectedProjectVersion: project.version });
} catch { denied = true; }
if (!denied) throw new Error("Non-assignee changed a project task");

await memberCaller.projectPlan.changeTaskStatus({ taskId: tasks[0].id, status: "in_progress", progress: 50, expectedVersion: tasks[0].version, expectedProjectVersion: project.version });
project = (await ownerCaller.project.getOverview({ projectId: project.id })).project;
const afterStart = await ownerCaller.projectPlan.list({ projectId: project.id });
const started = afterStart.phases[0]?.tasks[0];
if (started?.status !== "in_progress" || afterStart.phases[0]?.progress !== 50) throw new Error("Task start did not update phase progress");
await memberCaller.projectPlan.changeTaskStatus({ taskId: started.id, status: "done", actualOutcome: "隔离副本验证完成", expectedVersion: started.version, expectedProjectVersion: project.version });
const finalPlan = await ownerCaller.projectPlan.list({ projectId: project.id });
if (finalPlan.phases[0]?.progress !== 100 || finalPlan.phases[0]?.status !== "done") throw new Error("Completed task did not complete phase");
const myTasks = await memberCaller.projectPlan.myTasks({ statuses: ["done"], assignedByMe: false });
if (!myTasks.some(item => item.id === tasks[0].id)) throw new Error("Project task did not appear in member task list");

console.log(JSON.stringify({ success: true, projectId: project.id, phaseId: phase.id, taskId: tasks[0].id, requirementId: requirement.id, viewerReadVerified: true, unauthorizedWriteDenied: true, phaseProgressVerified: true, myTasksVerified: true }));
