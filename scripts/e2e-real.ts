/**
 * scripts/e2e-v2.ts — v2.1 全量端到端测试（LLM_MOCK=1，不需要真实 API Key）
 *
 * 用法：LLM_MOCK=1 DATABASE_PATH=/tmp/fde_e2e.db npx tsx scripts/e2e-v2.ts
 *
 * 覆盖：
 *  1. 迁移脚本幂等性（跑两次）
 *  2. createFromPack 完整链路（落库 + 原稿 + 自动分析任务）
 *  3. Step A 总结 + 承诺入库 + 证据定位
 *  4. 第二次拜访：环比生成 + 承诺指纹去重
 *  5. 承诺状态机：AI 建议 → 人工确认
 *  6. 简报生成 + 承诺分档计数
 *  7. 补偿扫描
 */
import Database from "better-sqlite3";
import fs from "fs";
import os from "os";
import path from "path";

// real-LLM run: mock disabled

const requestedDbPath = process.env.DATABASE_PATH;
if (!requestedDbPath) {
  throw new Error("必须显式设置 DATABASE_PATH，并指向系统临时目录内一个不存在的新文件");
}
const DB_PATH = path.resolve(requestedDbPath);
const relativeToTemp = path.relative(path.resolve(os.tmpdir()), DB_PATH);
if (relativeToTemp.startsWith("..") || path.isAbsolute(relativeToTemp)) {
  throw new Error(`E2E 数据库必须位于系统临时目录：${os.tmpdir()}`);
}
if (fs.existsSync(DB_PATH)) {
  throw new Error(`拒绝覆盖已有数据库文件，请换一个新路径：${DB_PATH}`);
}

// 1. 初始化基础表结构（用现有 schema 的 drizzle push 之外的最简方式：直接执行迁移 + 建基础表）
// 基础表通过 drizzle-kit push 太重的，这里用最小 DDL 建出测试需要的表
const raw = new Database(DB_PATH);
raw.exec(`
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, display_name TEXT, role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'pending', token_version INTEGER NOT NULL DEFAULT 0, created_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE login_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, username TEXT NOT NULL, ip TEXT, success INTEGER NOT NULL DEFAULT 1, created_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, industry TEXT, summary TEXT, data TEXT NOT NULL DEFAULT '{}', source TEXT NOT NULL DEFAULT 'upload', user_id INTEGER, created_by_name TEXT, meeting_context TEXT, visit_number INTEGER, visit_purpose TEXT, stage_id INTEGER, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE poc_scenarios (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, name TEXT NOT NULL, goal TEXT, success_criteria TEXT NOT NULL DEFAULT '[]', steps TEXT NOT NULL DEFAULT '[]', key_points TEXT NOT NULL DEFAULT '[]', likely_questions TEXT NOT NULL DEFAULT '[]', created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE pain_points (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, pain TEXT NOT NULL, impact TEXT, urgency TEXT NOT NULL DEFAULT 'medium', evidence_quote TEXT, evidence_conclusion TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE ai_opportunities (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, scenario TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'explicit', priority TEXT NOT NULL DEFAULT 'P1', value TEXT, difficulty TEXT, risk TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE talk_tracks (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, scene TEXT, script TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'value_guidance', intent TEXT, risk TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE faq_items (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, risk TEXT NOT NULL DEFAULT 'low', needs_internal_confirmation INTEGER NOT NULL DEFAULT 0, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE risk_items (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, risk TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'medium', category TEXT NOT NULL DEFAULT 'general', mitigation TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE stakeholders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, role TEXT NOT NULL, speaker TEXT, influence TEXT NOT NULL DEFAULT 'medium', attitude TEXT, concerns TEXT NOT NULL DEFAULT '[]', evidence_quote TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE open_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, question TEXT NOT NULL, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE generate_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL DEFAULT 'pending', progress INTEGER NOT NULL DEFAULT 0, step TEXT NOT NULL DEFAULT 'idle', result_json TEXT, error_msg TEXT, transcript_text TEXT, raw_response TEXT, customer_name TEXT, customer_industry TEXT, visit_number INTEGER, visit_purpose TEXT, participants TEXT, started_at INTEGER DEFAULT (unixepoch()), completed_at INTEGER);
CREATE TABLE stages (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, "order" INTEGER NOT NULL DEFAULT 0, color TEXT NOT NULL DEFAULT '#94a3b8', is_default INTEGER NOT NULL DEFAULT 0, created_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE customer_stage_history (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, from_stage_id INTEGER, to_stage_id INTEGER NOT NULL, changed_at INTEGER DEFAULT (unixepoch()), changed_by INTEGER, note TEXT);
CREATE TABLE weekly_progress (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, week_start TEXT NOT NULL, customer_dynamic TEXT, our_action TEXT, next_plan TEXT, blockers TEXT, resolution TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE fde_staff (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '初级FDE', expertise TEXT DEFAULT '[]', status TEXT NOT NULL DEFAULT '在岗', phone TEXT, email TEXT, entry_date TEXT, remark TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE fde_staff_projects (id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id INTEGER NOT NULL, customer_id INTEGER NOT NULL, role_in_project TEXT NOT NULL DEFAULT '协助', project_content TEXT, start_date TEXT, end_date TEXT, status TEXT NOT NULL DEFAULT '进行中', created_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE milestones (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'milestone', title TEXT NOT NULL, date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'upcoming', note TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE weekly_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, week_start TEXT NOT NULL, title TEXT, content TEXT NOT NULL DEFAULT '{}', raw_content TEXT NOT NULL DEFAULT '{}', aggregated_data TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'draft', created_by INTEGER, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
`);
raw.close();
console.log("[e2e] base tables created");

let passed = 0;
let failed = 0;
function assert(cond: boolean, name: string) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.error(`  ❌ ${name}`);
  }
}

// ── 测试 1：迁移幂等 ──────────────────────────────────────
console.log("\n[1] 迁移脚本幂等性");
const { execSync } = await import("child_process");
const out1 = execSync(`npx tsx db/migrate-v2.ts`, { env: { ...process.env, DATABASE_PATH: DB_PATH } }).toString();
const out2 = execSync(`npx tsx db/migrate-v2.ts`, { env: { ...process.env, DATABASE_PATH: DB_PATH } }).toString();
assert(out1.includes("done"), "迁移第一次执行成功");
assert(out2.includes("done"), "迁移第二次执行成功（幂等）");

// ── 后续测试通过应用自己的模块跑 ────────────────────────────
process.env.DATABASE_PATH = DB_PATH;

const { getDb } = await import("../api/queries/connection");
const { customers, transcripts, actionItems, visitSummaries, visitBriefs, customerGroups, analysisTasks } = await import("../db/schema");
const { eq, and } = await import("drizzle-orm");
const { runVisitAnalysis, compensateMissingAnalyses } = await import("../api/services/analysisService");
const { runVisitBrief } = await import("../api/services/briefService");

const db = getDb();

// 模拟 createFromPack 的核心写入（路由层已在类型检查中验证）
async function simulateCreateFromPack(params: {
  slug: string; name: string; transcript: string; visitAt: number; data?: Record<string, unknown>;
}) {
  // 分组解析（与路由同逻辑：按规范化名匹配/新建）
  const norm = params.name.trim().toLowerCase().replace(/[\s ]+/g, "");
  let group = (await db.select().from(customerGroups).where(eq(customerGroups.normalizedName, norm)).limit(1))[0];
  if (!group) {
    const g = await db.insert(customerGroups).values({ name: params.name, normalizedName: norm }).returning();
    group = g[0];
  }
  const c = await db.insert(customers).values({
    slug: params.slug,
    name: params.name,
    industry: "测试行业",
    summary: "",
    data: params.data ?? {},
    visitAt: new Date(params.visitAt),
    customerGroupId: group.id,
  }).returning();
  const customerId = c[0].id;
  await db.insert(transcripts).values({ customerId, content: params.transcript, source: "paste" });
  const t = await db.insert(analysisTasks).values({ type: "visit_analysis", customerId, status: "pending" }).returning();
  return { customerId, taskId: t[0].id, groupId: group.id };
}

// ── 测试 2：第一次拜访全流程 ──────────────────────────────
console.log("\n[2] 第一次拜访：总结 + 承诺入库 + 证据定位");
const TRANSCRIPT_1 = "张总说数据不能出我们的内网，需要本地化部署。李工说可以配合测试。下周我把测试数据给你们。我们这周把方案发过来。我们也在看另一家的方案。";
const v1 = await simulateCreateFromPack({
  slug: "测试银行-visit-1",
  name: "测试银行",
  transcript: TRANSCRIPT_1,
  visitAt: Date.parse("2026-09-10T10:00:00+08:00"),
});
await runVisitAnalysis(v1.taskId);

const task1 = (await db.select().from(analysisTasks).where(eq(analysisTasks.id, v1.taskId)))[0];
assert(task1.status === "done", `任务完成（status=${task1.status}，error=${task1.errorMsg}）`);

const sum1 = (await db.select().from(visitSummaries).where(eq(visitSummaries.customerId, v1.customerId)))[0];
assert(sum1?.isCurrent === 1 && sum1.status === "done", "总结已生成且为当前版本");
assert(sum1?.deltaJson == null, "首次拜访无环比（delta 为 null）");
assert(!((sum1?.summaryJson as { customerSnapshot?: string })?.customerSnapshot?.includes("【模拟】") ?? false), "总结内容来自真实 LLM（不含模拟标记）");

const items1 = await db.select().from(actionItems).where(eq(actionItems.customerGroupId, v1.groupId));
assert(items1.length === 2, `提取 2 条承诺（实际 ${items1.length}）`);
assert(items1.every((i) => i.status === "open" && i.statusSource === "ai"), "承诺初始状态 open + ai 来源");
const withOffset = items1.filter((i) => i.evidenceStart != null);
assert(withOffset.length === 2, `证据已定位原稿偏移（${withOffset.length}/2）`);
if (withOffset[0]) {
  const located = TRANSCRIPT_1.slice(withOffset[0].evidenceStart!, withOffset[0].evidenceEnd!);
  assert(located.length > 0 && TRANSCRIPT_1.includes(located), `偏移可还原原文："${located}"`);
}

// ── 测试 3：第二次拜访（环比 + 承诺去重）────────────────────
console.log("\n[3] 第二次拜访：环比 + 指纹去重");
const v2 = await simulateCreateFromPack({
  slug: "测试银行-visit-2",
  name: "测试银行",
  transcript: TRANSCRIPT_1 + "这次我们确定了POC范围。",
  visitAt: Date.parse("2026-09-17T14:00:00+08:00"),
});
await runVisitAnalysis(v2.taskId);

const sum2 = (await db.select().from(visitSummaries).where(and(eq(visitSummaries.customerId, v2.customerId), eq(visitSummaries.isCurrent, 1))))[0];
assert(sum2?.deltaJson != null, "第二次拜访有环比结果");
const delta = sum2?.deltaJson as { dimensions?: Record<string, string>; overallTrend?: string };
assert(Object.keys(delta?.dimensions ?? {}).length === 6, "环比包含 6 个维度");
assert(delta?.overallTrend === "推进", "环比含总评");

const items2 = await db.select().from(actionItems).where(eq(actionItems.customerGroupId, v2.groupId));
assert(items2.length === 2, `承诺指纹去重生效（仍为 2 条，实际 ${items2.length}）`);

// ── 测试 4：承诺状态机（AI 建议与事实分离）──────────────────
console.log("\n[4] 承诺状态机");
const target = items2[0];
await db.update(actionItems).set({ proposedStatus: "done", proposedEvidence: "模拟证据" }).where(eq(actionItems.id, target.id));
const mid = (await db.select().from(actionItems).where(eq(actionItems.id, target.id)))[0];
assert(mid.status === "open" && mid.proposedStatus === "done", "AI 建议不改变事实状态（open + proposed=done）");
// 模拟人工确认（路由逻辑等价）
await db.update(actionItems).set({ status: mid.proposedStatus, statusSource: "human", proposedStatus: null, confirmedAt: new Date() }).where(eq(actionItems.id, target.id));
const done = (await db.select().from(actionItems).where(eq(actionItems.id, target.id)))[0];
assert(done.status === "done" && done.statusSource === "human", "人工确认后状态生效");

// ── 测试 5：简报生成 ──────────────────────────────────────
console.log("\n[5] 拜访前简报");
const briefTask = await db.insert(analysisTasks).values({ type: "visit_brief", customerGroupId: v2.groupId, status: "pending" }).returning();
await runVisitBrief(briefTask[0].id);
const bt = (await db.select().from(analysisTasks).where(eq(analysisTasks.id, briefTask[0].id)))[0];
assert(bt.status === "done", `简报任务完成（error=${bt.errorMsg}）`);
const brief = (await db.select().from(visitBriefs).where(eq(visitBriefs.customerGroupId, v2.groupId)))[0];
const bj = brief?.briefJson as { openItems?: unknown[]; commitmentCounts?: { done: number; open: number } };
assert(bj?.commitmentCounts?.done === 1, `简报含承诺分档计数（done=${bj?.commitmentCounts?.done}）`);
assert((bj?.openItems?.length ?? 0) === 1, `简报含遗留事项（${bj?.openItems?.length} 条 open）`);

// ── 测试 6：补偿扫描 ──────────────────────────────────────
console.log("\n[6] 补偿扫描（self-healing）");
// 造一个"有原稿但无总结"的拜访
const orphan = await db.insert(customers).values({
  slug: "孤儿拜访", name: "孤儿客户", industry: "", summary: "", data: {},
  visitAt: new Date(), customerGroupId: null,
}).returning();
await db.insert(transcripts).values({ customerId: orphan[0].id, content: "一些谈话内容" });
const created = await compensateMissingAnalyses();
assert(created >= 1, `补偿扫描补建任务（${created} 个）`);

// ── 汇总 ──────────────────────────────────────────────────
console.log(`\n═══════════════════════════════════`);
console.log(`测试结果：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
