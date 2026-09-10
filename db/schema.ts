import {
  sqliteTable,
  integer,
  text,
} from "drizzle-orm/sqlite-core";

// ── Users ───────────────────────────────────────────────

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name"),
  role: text("role").notNull().default("user"),
  status: text("status").notNull().default("pending"), // pending / approved / rejected
  tokenVersion: integer("token_version").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Login Logs ──────────────────────────────────────────

export const loginLogs = sqliteTable("login_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  username: text("username").notNull(),
  ip: text("ip"),
  success: integer("success").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Customers ───────────────────────────────────────────

export const customers = sqliteTable("customers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  industry: text("industry"),
  summary: text("summary"),
  data: text("data", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
  source: text("source").notNull().default("upload"),
  userId: integer("user_id"),
  createdByName: text("created_by_name"),
  meetingContext: text("meeting_context"),
  visitNumber: integer("visit_number"),
  visitPurpose: text("visit_purpose"),
  stageId: integer("stage_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── POC Scenarios ───────────────────────────────────────

export const pocScenarios = sqliteTable("poc_scenarios", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  name: text("name").notNull(),
  goal: text("goal"),
  successCriteria: text("success_criteria", { mode: "json" }).notNull().$type<string[]>().default([]),
  steps: text("steps", { mode: "json" }).notNull().$type<string[]>().default([]),
  keyPoints: text("key_points", { mode: "json" }).notNull().$type<string[]>().default([]),
  likelyQuestions: text("likely_questions", { mode: "json" }).notNull().$type<string[]>().default([]),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Pain Points ─────────────────────────────────────────

export const painPoints = sqliteTable("pain_points", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  pain: text("pain").notNull(),
  impact: text("impact"),
  urgency: text("urgency").notNull().default("medium"),
  evidenceQuote: text("evidence_quote"),
  evidenceConclusion: text("evidence_conclusion"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── AI Opportunities (Scene Library) ────────────────────

export const aiOpportunities = sqliteTable("ai_opportunities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  scenario: text("scenario").notNull(),
  type: text("type").notNull().default("explicit"),
  priority: text("priority").notNull().default("P1"),
  value: text("value"),
  difficulty: text("difficulty"),
  risk: text("risk"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Talk Tracks ─────────────────────────────────────────

export const talkTracks = sqliteTable("talk_tracks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  scene: text("scene"),
  script: text("script").notNull(),
  type: text("type").notNull().default("value_guidance"),
  intent: text("intent"),
  risk: text("risk"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── FAQ Items ───────────────────────────────────────────

export const faqItems = sqliteTable("faq_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  risk: text("risk").notNull().default("low"),
  needsInternalConfirmation: integer("needs_internal_confirmation").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Risk Items ──────────────────────────────────────────

export const riskItems = sqliteTable("risk_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  risk: text("risk").notNull(),
  level: text("level").notNull().default("medium"),
  category: text("category").notNull().default("general"),
  mitigation: text("mitigation"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Stakeholders ────────────────────────────────────────

export const stakeholders = sqliteTable("stakeholders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  role: text("role").notNull(),
  speaker: text("speaker"),
  influence: text("influence").notNull().default("medium"),
  attitude: text("attitude"),
  concerns: text("concerns", { mode: "json" }).notNull().$type<string[]>().default([]),
  evidenceQuote: text("evidence_quote"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Open Questions ──────────────────────────────────────

export const openQuestions = sqliteTable("open_questions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  question: text("question").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Generate Tasks (Background Processing) ──────────────

export const generateTasks = sqliteTable("generate_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  status: text("status").notNull().default("pending"),
  progress: integer("progress").notNull().default(0),
  step: text("step").notNull().default("idle"),
  resultJson: text("result_json", { mode: "json" }),
  errorMsg: text("error_msg"),
  transcriptText: text("transcript_text"),
  rawResponse: text("raw_response"),
  customerName: text("customer_name"),
  customerIndustry: text("customer_industry"),
  visitNumber: integer("visit_number"),
  visitPurpose: text("visit_purpose"),
  participants: text("participants"),
  startedAt: integer("started_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  completedAt: integer("completed_at", { mode: "timestamp" }),
});

// ── Stages (Customer Funnel) ────────────────────────────

export const stages = sqliteTable("stages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  order: integer("order").notNull().default(0),
  color: text("color").notNull().default("#94a3b8"),
  isDefault: integer("is_default").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Customer Stage History ──────────────────────────────

export const customerStageHistory = sqliteTable("customer_stage_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  fromStageId: integer("from_stage_id"),
  toStageId: integer("to_stage_id").notNull(),
  changedAt: integer("changed_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  changedBy: integer("changed_by"),
  note: text("note"),
});

// ── Weekly Progress ─────────────────────────────────────

export const weeklyProgress = sqliteTable("weekly_progress", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  weekStart: text("week_start").notNull(),
  customerDynamic: text("customer_dynamic"),
  ourAction: text("our_action"),
  nextPlan: text("next_plan"),
  blockers: text("blockers"),
  resolution: text("resolution"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── FDE Staff (Personnel Resource Library) ──────────────

export const fdeStaff = sqliteTable("fde_staff", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  role: text("role").notNull().default("初级FDE"),
  expertise: text("expertise", { mode: "json" }).$type<string[]>().default([]),
  status: text("status").notNull().default("在岗"),
  phone: text("phone"),
  email: text("email"),
  entryDate: text("entry_date"),
  remark: text("remark"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── FDE Staff Projects (Assignment) ─────────────────────

export const fdeStaffProjects = sqliteTable("fde_staff_projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  staffId: integer("staff_id").notNull(),
  customerId: integer("customer_id").notNull(),
  roleInProject: text("role_in_project").notNull().default("协助"),
  projectContent: text("project_content"),
  startDate: text("start_date"),
  endDate: text("end_date"),
  status: text("status").notNull().default("进行中"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Milestones ──────────────────────────────────────────

export const milestones = sqliteTable("milestones", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  type: text("type").notNull().default("milestone"),
  title: text("title").notNull(),
  date: text("date").notNull(),
  status: text("status").notNull().default("upcoming"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});

// ── Weekly Reports (AI-generated team weekly report) ────

export const weeklyReports = sqliteTable("weekly_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  weekStart: text("week_start").notNull(),
  title: text("title"),
  content: text("content", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
  rawContent: text("raw_content", { mode: "json" }).$type<Record<string, unknown>>(),
  aggregatedData: text("aggregated_data", { mode: "json" }).$type<Record<string, unknown>>(),
  status: text("status").notNull().default("draft"),
  createdBy: integer("created_by"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
});
