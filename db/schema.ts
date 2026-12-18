import {
  sqliteTable,
  integer,
  real,
  text,
  index,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { REQUIREMENT_STAGES } from "../contracts/requirementStage";

// ── Users ───────────────────────────────────────────────

// Singleton configuration: an explicit disabled/error record never falls back to env.
export const aiServiceConfigs = sqliteTable("ai_service_configs", {
  id: integer("id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  encryptedKey: text("encrypted_key"),
  nonce: text("nonce"),
  authTag: text("auth_tag"),
  baseUrl: text("base_url"),
  model: text("model"),
  /** 商汤端点「深度思考」开关；默认开启，关闭后 chat/completions 显式传 thinking.type=disabled。 */
  thinkingEnabled: integer("thinking_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  version: integer("version").notNull(),
  checksJson: text("checks_json", { mode: "json" }).$type<import("../contracts/aiService").AiChecks | null>(),
  checkedAt: integer("checked_at", { mode: "timestamp" }),
  updatedBy: integer("updated_by").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const users = sqliteTable(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    displayName: text("display_name"),
    realName: text("real_name"),
    source: text("source").notNull().default("local"), // 'local' (自注册) | 'github' (GitHub 授权)
    role: text("role").notNull().default("user"),
    status: text("status").notNull().default("pending"), // pending / approved / rejected / disabled
    mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(false),
    tokenVersion: integer("token_version").notNull().default(0),
    githubId: text("github_id"),
    email: text("email"),
    avatarUrl: text("avatar_url"),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("users_username_unique").on(table.username),
    uniqueIndex("users_github_id_unique").on(table.githubId),
    index("idx_users_status_created").on(table.status, table.createdAt),
  ]
);

// ── 用户权限授权（报价审批 / 合同定稿） ──────────────────

export const userPermissions = sqliteTable(
  "user_permissions",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    permission: text("permission").notNull(),
    grantedBy: integer("granted_by").references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    primaryKey({ columns: [table.userId, table.permission] }),
    index("idx_user_permissions_permission").on(table.permission, table.userId),
  ]
);

// ── Login Logs ──────────────────────────────────────────

export const loginLogs = sqliteTable(
  "login_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id"),
    username: text("username").notNull(),
    ip: text("ip"),
    success: integer("success").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_login_logs_perf").on(table.success, table.userId, table.createdAt),
  ]
);

// ── Customers ───────────────────────────────────────────

export const customers = sqliteTable("customers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  industry: text("industry"),
  summary: text("summary"),
  data: text("data", { mode: "json" })
    .notNull()
    .$type<Record<string, unknown>>(),
  source: text("source").notNull().default("upload"),
  userId: integer("user_id"),
  createdByName: text("created_by_name"),
  meetingContext: text("meeting_context"),
  visitNumber: integer("visit_number"),
  visitPurpose: text("visit_purpose"),
  stageId: integer("stage_id"),
  // v2.1 新增：真实业务拜访时间（unix 时间戳，精确到分；与 created_at 录入时间绝不混用）
  visitAt: integer("visit_at", { mode: "timestamp" }),
  // v2.1 新增：关联 customer_groups.id（稳定客户身份）
  customerGroupId: integer("customer_group_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Customer Groups（稳定客户身份，v2.1 新增）────────────

export const customerGroups = sqliteTable("customer_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(), // 展示名（可改，如客户改名）
  normalizedName: text("normalized_name").notNull().unique(), // 规范化名（去空格/大小写/全半角）
  // UI 的当前主要业务状态标签；不是多商机/多项目实体模型。
  primaryBusinessState: text("primary_business_state")
    .notNull()
    .default("opportunity"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

export const customerMasterProfiles = sqliteTable("customer_master_profiles", {
  customerGroupId: integer("customer_group_id").primaryKey().references(() => customerGroups.id),
  industry: text("industry"),
  focusStageId: integer("focus_stage_id").references(() => stages.id),
  initialFollowerUserId: integer("initial_follower_user_id").references(() => users.id, { onDelete: "set null" }),
});

// ── Workspace Projects（客户与项目分离的项目空间）───────

export const projects = sqliteTable(
  "projects",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    code: text("code").notNull(),
    customerGroupId: integer("customer_group_id")
      .notNull()
      .references(() => customerGroups.id),
    name: text("name").notNull(),
    businessType: text("business_type").notNull().default("opportunity"),
    stageId: integer("stage_id"),
    status: text("status").notNull().default("active"),
    isBlocked: integer("is_blocked").notNull().default(0),
    accessLevel: text("access_level").notNull().default("internal"),
    background: text("background"),
    objective: text("objective"),
    scope: text("scope"),
    acceptance: text("acceptance"),
    currentSituation: text("current_situation"),
    ownerUserId: integer("owner_user_id")
      .notNull()
      .references(() => users.id),
    riskLevel: text("risk_level").notNull().default("low"),
    version: integer("version").notNull().default(0),
    memoryRevision: integer("memory_revision").notNull().default(0),
    summaryStatus: text("summary_status").notNull().default("stale"),
    summaryGeneratedFromRevision: integer("summary_generated_from_revision"),
    startAt: integer("start_at", { mode: "timestamp" }),
    dueAt: integer("due_at", { mode: "timestamp" }),
    completedAt: integer("completed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_projects_code").on(table.code),
    index("idx_projects_customer_status").on(
      table.customerGroupId,
      table.status,
      table.id
    ),
    index("idx_projects_owner_status").on(
      table.ownerUserId,
      table.status,
      table.id
    ),
    index("idx_projects_updated").on(table.updatedAt, table.id),
  ]
);

// Stable keys and tombstones make ambiguous create/delete responses recoverable.
export const projectKeyItems = sqliteTable("project_key_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  key: text("key").notNull(),
  text: text("text").notNull(),
  initialText: text("initial_text").notNull(),
  version: integer("version").notNull().default(0),
  lastOperation: text("last_operation").notNull(),
  createdBy: integer("created_by").notNull().references(() => users.id),
  updatedBy: integer("updated_by").notNull().references(() => users.id),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  deletedAt: integer("deleted_at", { mode: "timestamp" }),
}, table => [
  uniqueIndex("idx_project_key_items_key").on(table.projectId, table.key),
  index("idx_project_key_items_order").on(table.projectId, table.createdAt, table.id),
]);

// Published snapshots retain their immutable files even after a later removal.
export const projectArchitectureFiles = sqliteTable("project_architecture_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  key: text("key").notNull(),
  draftId: text("draft_id").notNull(),
  name: text("name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  storageKey: text("storage_key").notNull(),
  state: text("state", { enum: ["staged", "published", "discarded"] }).notNull().default("staged"),
  uploadedBy: integer("uploaded_by").notNull().references(() => users.id),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  clearedAt: integer("cleared_at", { mode: "timestamp" }),
}, table => [uniqueIndex("idx_project_architecture_file_key").on(table.projectId, table.key)]);
export const projectArchitectureCollections = sqliteTable("project_architecture_collections", {
  projectId: integer("project_id").primaryKey().references(() => projects.id),
  version: integer("version").notNull().default(0),
});
export const projectArchitectureDrafts = sqliteTable("project_architecture_drafts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  draftId: text("draft_id").notNull(),
  actorId: integer("actor_id").notNull().references(() => users.id),
  cancelled: integer("cancelled").notNull().default(0),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
}, table => [uniqueIndex("idx_project_architecture_draft").on(table.projectId, table.draftId)]);
export const projectArchitectureRevisions = sqliteTable("project_architecture_revisions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  version: integer("version").notNull(),
  operationId: text("operation_id").notNull(),
  requestHash: text("request_hash").notNull(),
  snapshot: text("snapshot", { mode: "json" }).$type<{ system: string[]; business: string[] }>().notNull(),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
}, table => [
  uniqueIndex("idx_project_architecture_revision").on(table.projectId, table.version),
  uniqueIndex("idx_project_architecture_operation").on(table.projectId, table.operationId),
]);

export const projectMembers = sqliteTable(
  "project_members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").notNull(),
    canViewConfidential: integer("can_view_confidential").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    joinedAt: integer("joined_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    leftAt: integer("left_at", { mode: "timestamp" }),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_members_active")
      .on(table.projectId, table.userId)
      .where(sql`${table.leftAt} IS NULL`),
    index("idx_project_members_user_active").on(
      table.userId,
      table.leftAt,
      table.projectId
    ),
  ]
);

export const projectStateHistory = sqliteTable(
  "project_state_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    changeType: text("change_type").notNull(),
    beforeJson: text("before_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    afterJson: text("after_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    reason: text("reason"),
    changedBy: integer("changed_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_project_state_history_project").on(table.projectId, table.id),
  ]
);

// ── Workspace legacy evidence assignments ──────────────

export const legacyRecordAssignments = sqliteTable(
  "legacy_record_assignments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerGroupId: integer("customer_group_id")
      .notNull()
      .references(() => customerGroups.id),
    sourceType: text("source_type").notNull(),
    sourceId: integer("source_id").notNull(),
    suggestedProjectId: integer("suggested_project_id")
      .notNull()
      .references(() => projects.id),
    confidence: integer("confidence"),
    suggestionReason: text("suggestion_reason"),
    status: text("status").notNull().default("pending"),
    reviewedBy: integer("reviewed_by").references(() => users.id),
    reviewedAt: integer("reviewed_at", { mode: "timestamp" }),
    reviewReason: text("review_reason"),
    version: integer("version").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_legacy_assignment_unique").on(
      table.sourceType,
      table.sourceId,
      table.suggestedProjectId
    ),
    index("idx_legacy_assignment_inbox").on(
      table.customerGroupId,
      table.status,
      table.id
    ),
  ]
);

export const projectSourceLinks = sqliteTable(
  "project_source_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    customerGroupId: integer("customer_group_id")
      .notNull()
      .references(() => customerGroups.id),
    sourceType: text("source_type").notNull(),
    sourceId: integer("source_id").notNull(),
    visibility: text("visibility").notNull().default("project"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_source_unique").on(
      table.projectId,
      table.sourceType,
      table.sourceId
    ),
    index("idx_project_source_lookup").on(
      table.sourceType,
      table.sourceId,
      table.projectId
    ),
    index("idx_project_source_customer").on(table.customerGroupId, table.id),
  ]
);

// ── Workspace project memory (manual facts and evidence) ─

export const sourceDocuments = sqliteTable(
  "source_documents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    customerGroupId: integer("customer_group_id")
      .notNull()
      .references(() => customerGroups.id),
    sourceType: text("source_type").notNull(),
    title: text("title").notNull(),
    summary: text("summary"),
    contentText: text("content_text"),
    externalUrl: text("external_url"),
    originalFileName: text("original_file_name"),
    mimeType: text("mime_type"),
    fileSize: integer("file_size"),
    materialStage: text("material_stage"),
    fileSha256: text("file_sha256"),
    storageKey: text("storage_key"),
    visibility: text("visibility").notNull().default("members"),
    occurredAt: integer("occurred_at", { mode: "timestamp" }).notNull(),
    replacesSourceDocumentId: integer("replaces_source_document_id"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(0),
    archivedAt: integer("archived_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_source_documents_project_time").on(
      table.projectId,
      table.occurredAt,
      table.id
    ),
    index("idx_source_documents_customer").on(table.customerGroupId, table.id),
    uniqueIndex("idx_source_documents_project_hash")
      .on(table.projectId, table.fileSha256)
      .where(sql`${table.fileSha256} IS NOT NULL`),
  ]
);

export const sourceDocumentExtractions = sqliteTable(
  "source_document_extractions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sourceDocumentId: integer("source_document_id")
      .notNull()
      .references(() => sourceDocuments.id),
    version: integer("version").notNull().default(1),
    status: text("status").notNull().default("pending"),
    parserType: text("parser_type").notNull(),
    parserVersion: text("parser_version").notNull(),
    fileSha256: text("file_sha256"),
    contentText: text("content_text"),
    locatorJson: text("locator_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    confidence: integer("confidence"),
    pageCount: integer("page_count"),
    sheetNamesJson: text("sheet_names_json", { mode: "json" }).$type<
      string[] | null
    >(),
    characterCount: integer("character_count").notNull().default(0),
    requiresReview: integer("requires_review").notNull().default(0),
    reviewedBy: integer("reviewed_by").references(() => users.id),
    reviewedAt: integer("reviewed_at", { mode: "timestamp" }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_source_extractions_version").on(
      table.sourceDocumentId,
      table.version
    ),
    index("idx_source_extractions_status").on(table.status, table.id),
  ]
);

export const projectAiRuns = sqliteTable(
  "project_ai_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    status: text("status").notNull().default("pending"),
    sourceScopeJson: text("source_scope_json", { mode: "json" })
      .notNull()
      .$type<number[]>(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    inputHash: text("input_hash").notNull(),
    baseMemoryRevision: integer("base_memory_revision").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    startedAt: integer("started_at", { mode: "timestamp" }),
    completedAt: integer("completed_at", { mode: "timestamp" }),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_ai_runs_input").on(
      table.projectId,
      table.inputHash,
      table.promptVersion
    ),
    index("idx_project_ai_runs_status").on(
      table.projectId,
      table.status,
      table.id
    ),
  ]
);

export const projectAiCandidates = sqliteTable(
  "project_ai_candidates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    aiRunId: integer("ai_run_id")
      .notNull()
      .references(() => projectAiRuns.id),
    candidateType: text("candidate_type").notNull(),
    operationType: text("operation_type").notNull().default("create"),
    targetEntityType: text("target_entity_type"),
    targetEntityId: integer("target_entity_id"),
    baseMemoryRevision: integer("base_memory_revision").notNull().default(0),
    candidateKey: text("candidate_key"),
    dependencyKeysJson: text("dependency_keys_json", { mode: "json" }).$type<
      string[] | null
    >(),
    payloadVersion: integer("payload_version").notNull().default(1),
    payloadJson: text("payload_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    sourceDocumentId: integer("source_document_id")
      .notNull()
      .references(() => sourceDocuments.id),
    evidenceQuote: text("evidence_quote").notNull(),
    evidenceLocatorJson: text("evidence_locator_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    duplicateOfType: text("duplicate_of_type"),
    duplicateOfId: integer("duplicate_of_id"),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("pending"),
    targetMode: text("target_mode"),
    acceptedEntityType: text("accepted_entity_type"),
    acceptedEntityId: integer("accepted_entity_id"),
    reviewedBy: integer("reviewed_by").references(() => users.id),
    reviewedAt: integer("reviewed_at", { mode: "timestamp" }),
    reviewReason: text("review_reason"),
    version: integer("version").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_ai_candidates_dedupe").on(table.dedupeKey),
    index("idx_project_ai_candidates_inbox").on(
      table.projectId,
      table.status,
      table.candidateType,
      table.id
    ),
  ]
);

export const projectProgressUpdates = sqliteTable(
  "project_progress_updates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    title: text("title").notNull(),
    completedItems: text("completed_items"),
    inProgressItems: text("in_progress_items"),
    blockers: text("blockers"),
    nextSteps: text("next_steps"),
    occurredAt: integer("occurred_at", { mode: "timestamp" }).notNull(),
    sourceDocumentId: integer("source_document_id").references(
      () => sourceDocuments.id
    ),
    origin: text("origin").notNull().default("manual"),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_project_progress_project_time").on(
      table.projectId,
      table.occurredAt,
      table.id
    ),
    index("idx_project_progress_source").on(table.sourceDocumentId, table.id),
  ]
);

export const projectStakeholders = sqliteTable(
  "project_stakeholders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    title: text("title"),
    projectRole: text("project_role"),
    concerns: text("concerns"),
    influence: text("influence").notNull().default("medium"),
    attitude: text("attitude").notNull().default("neutral"),
    lastInteractionAt: integer("last_interaction_at", { mode: "timestamp" }),
    sourceDocumentId: integer("source_document_id").references(
      () => sourceDocuments.id
    ),
    version: integer("version").notNull().default(0),
    archivedAt: integer("archived_at", { mode: "timestamp" }),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_project_stakeholders_project").on(
      table.projectId,
      table.archivedAt,
      table.id
    ),
  ]
);

export const projectRisks = sqliteTable(
  "project_risks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    code: text("code").notNull(),
    description: text("description").notNull(),
    impact: text("impact"),
    likelihood: text("likelihood").notNull().default("medium"),
    mitigation: text("mitigation"),
    ownerUserId: integer("owner_user_id").references(() => users.id),
    status: text("status").notNull().default("open"),
    deletedAt: integer("deleted_at", { mode: "timestamp" }),
    deletedBy: integer("deleted_by").references(() => users.id),
    sourceDocumentId: integer("source_document_id").references(
      () => sourceDocuments.id
    ),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_risks_code").on(table.projectId, table.code),
    index("idx_project_risks_status").on(
      table.projectId,
      table.status,
      table.id
    ),
  ]
);

export const projectSummaries = sqliteTable(
  "project_summaries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    memoryRevision: integer("memory_revision").notNull(),
    status: text("status").notNull().default("pending"),
    summaryJson: text("summary_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    evidenceJson: text("evidence_json", { mode: "json" }).$type<
      Record<string, unknown>[] | null
    >(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    errorMessage: text("error_message"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    completedAt: integer("completed_at", { mode: "timestamp" }),
  },
  table => [
    uniqueIndex("idx_project_summaries_revision").on(
      table.projectId,
      table.memoryRevision
    ),
    index("idx_project_summaries_status").on(
      table.projectId,
      table.status,
      table.id
    ),
  ]
);

export const projectEvents = sqliteTable(
  "project_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    eventType: text("event_type").notNull(),
    title: text("title").notNull(),
    summary: text("summary"),
    occurredAt: integer("occurred_at", { mode: "timestamp" }).notNull(),
    sourceState: text("source_state").notNull().default("human"),
    targetType: text("target_type"),
    targetId: integer("target_id"),
    actionType: text("action_type"),
    importance: text("importance"),
    batchKey: text("batch_key"),
    metadataJson: text("metadata_json", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    uniqueKey: text("unique_key").notNull(),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_events_unique_key").on(table.uniqueKey),
    index("idx_project_events_timeline").on(
      table.projectId,
      table.occurredAt,
      table.id
    ),
    index("idx_project_events_type").on(
      table.projectId,
      table.eventType,
      table.id
    ),
    index("idx_project_events_batch").on(table.projectId, table.batchKey),
  ]
);

export const requirements = sqliteTable(
  "requirements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    code: text("code").notNull(),
    title: text("title").notNull(),
    stage: text("stage", { enum: REQUIREMENT_STAGES }).notNull().default("产品定位"),
    customerStatement: text("customer_statement"),
    businessValue: text("business_value"),
    priority: text("priority").notNull().default("medium"),
    status: text("status").notNull().default("proposed"),
    ownerUserId: integer("owner_user_id").references(() => users.id),
    confirmationNote: text("confirmation_note"),
    confirmedBy: integer("confirmed_by").references(() => users.id),
    confirmedAt: integer("confirmed_at", { mode: "timestamp" }),
    rejectionReason: text("rejection_reason"),
    deletedAt: integer("deleted_at", { mode: "timestamp" }),
    deletedBy: integer("deleted_by").references(() => users.id),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_requirements_project_code").on(
      table.projectId,
      table.code
    ),
    index("idx_requirements_project_status").on(
      table.projectId,
      table.status,
      table.id
    ),
  ]
);

export const requirementRevisions = sqliteTable(
  "requirement_revisions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    requirementId: integer("requirement_id")
      .notNull()
      .references(() => requirements.id),
    revision: integer("revision").notNull(),
    beforeJson: text("before_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    afterJson: text("after_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    changeReason: text("change_reason").notNull(),
    changedBy: integer("changed_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_requirement_revisions_number").on(
      table.requirementId,
      table.revision
    ),
    index("idx_requirement_revisions_requirement").on(
      table.requirementId,
      table.id
    ),
  ]
);

// ── Workspace project plan（阶段、任务与需求执行关系）────

export const projectPlanItems = sqliteTable(
  "project_plan_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    parentId: integer("parent_id"),
    itemType: text("item_type").notNull(), // phase / task
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    ownerUserId: integer("owner_user_id").references(() => users.id),
    assignedBy: integer("assigned_by").references(() => users.id),
    assignedAt: integer("assigned_at", { mode: "timestamp" }),
    priority: text("priority").notNull().default("medium"),
    status: text("status").notNull().default("not_started"),
    progress: integer("progress").notNull().default(0),
    plannedStartDate: text("planned_start_date"),
    plannedEndDate: text("planned_end_date"),
    actualStartAt: integer("actual_start_at", { mode: "timestamp" }),
    actualEndAt: integer("actual_end_at", { mode: "timestamp" }),
    estimatedDays: integer("estimated_days"),
    expectedOutcome: text("expected_outcome"),
    actualOutcome: text("actual_outcome"),
    dependencyNote: text("dependency_note"),
    blockerNote: text("blocker_note"),
    notes: text("notes"),
    sortOrder: integer("sort_order").notNull().default(0),
    deletedAt: integer("deleted_at", { mode: "timestamp" }),
    deletedBy: integer("deleted_by").references(() => users.id),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_plan_code").on(table.projectId, table.code),
    index("idx_project_plan_hierarchy").on(
      table.projectId,
      table.parentId,
      table.sortOrder,
      table.id
    ),
    index("idx_project_plan_owner_status").on(
      table.ownerUserId,
      table.status,
      table.id
    ),
  ]
);

export const projectTaskRequirementLinks = sqliteTable(
  "project_task_requirement_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: integer("task_id")
      .notNull()
      .references(() => projectPlanItems.id),
    requirementId: integer("requirement_id")
      .notNull()
      .references(() => requirements.id),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_task_requirement_unique").on(
      table.taskId,
      table.requirementId
    ),
    index("idx_project_task_requirement_project").on(
      table.projectId,
      table.requirementId,
      table.taskId
    ),
  ]
);

export const projectPlanItemEvents = sqliteTable(
  "project_plan_item_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    itemId: integer("item_id")
      .notNull()
      .references(() => projectPlanItems.id),
    eventType: text("event_type").notNull(),
    oldValueJson: text("old_value_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    newValueJson: text("new_value_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [index("idx_project_plan_events_item").on(table.itemId, table.id)]
);

// ── Workspace delivery chain ───────────────────────────

export const deliveryVersions = sqliteTable(
  "delivery_versions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    versionNo: text("version_no").notNull(),
    name: text("name").notNull(),
    scope: text("scope").notNull(),
    status: text("status").notNull().default("draft"),
    ownerUserId: integer("owner_user_id").references(() => users.id),
    plannedReleaseDate: text("planned_release_date"),
    releasedAt: integer("released_at", { mode: "timestamp" }),
    deploymentEnvironment: text("deployment_environment"),
    knownIssues: text("known_issues"),
    customerFeedback: text("customer_feedback"),
    acceptanceConclusion: text("acceptance_conclusion"),
    acceptedAt: integer("accepted_at", { mode: "timestamp" }),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_delivery_versions_project_no").on(
      table.projectId,
      table.versionNo
    ),
    index("idx_delivery_versions_project_status").on(
      table.projectId,
      table.status,
      table.id
    ),
  ]
);

export const deliveryArtifacts = sqliteTable(
  "delivery_artifacts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryVersionId: integer("delivery_version_id")
      .notNull()
      .references(() => deliveryVersions.id),
    artifactType: text("artifact_type").notNull(),
    name: text("name").notNull(),
    externalUrl: text("external_url"),
    description: text("description"),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_delivery_artifacts_version").on(
      table.deliveryVersionId,
      table.id
    ),
  ]
);

export const deliveryTestRecords = sqliteTable(
  "delivery_test_records",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryVersionId: integer("delivery_version_id")
      .notNull()
      .references(() => deliveryVersions.id),
    name: text("name").notNull(),
    testType: text("test_type").notNull().default("functional"),
    scope: text("scope"),
    environment: text("environment"),
    passedCount: integer("passed_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    conclusion: text("conclusion"),
    executedAt: integer("executed_at", { mode: "timestamp" }),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_delivery_tests_version").on(table.deliveryVersionId, table.id),
  ]
);

export const deliveryRequirementLinks = sqliteTable(
  "delivery_requirement_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    deliveryVersionId: integer("delivery_version_id")
      .notNull()
      .references(() => deliveryVersions.id),
    requirementId: integer("requirement_id")
      .notNull()
      .references(() => requirements.id),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_delivery_requirement_unique").on(
      table.deliveryVersionId,
      table.requirementId
    ),
    index("idx_delivery_requirement_project").on(
      table.projectId,
      table.requirementId
    ),
  ]
);

export const deliveryDecisionLinks = sqliteTable(
  "delivery_decision_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    deliveryVersionId: integer("delivery_version_id")
      .notNull()
      .references(() => deliveryVersions.id),
    decisionId: integer("decision_id")
      .notNull()
      .references(() => decisions.id),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_delivery_decision_unique").on(
      table.deliveryVersionId,
      table.decisionId
    ),
  ]
);

export const deliveryTaskLinks = sqliteTable(
  "delivery_task_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    deliveryVersionId: integer("delivery_version_id")
      .notNull()
      .references(() => deliveryVersions.id),
    taskId: integer("task_id")
      .notNull()
      .references(() => projectPlanItems.id),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_delivery_task_unique").on(
      table.deliveryVersionId,
      table.taskId
    ),
  ]
);

export const deploymentRecords = sqliteTable(
  "deployment_records",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryVersionId: integer("delivery_version_id")
      .notNull()
      .references(() => deliveryVersions.id),
    environmentType: text("environment_type").notNull(),
    environmentName: text("environment_name").notNull(),
    deploymentUrl: text("deployment_url"),
    revision: text("revision"),
    status: text("status").notNull().default("deployed"),
    verificationConclusion: text("verification_conclusion"),
    rollbackRevision: text("rollback_revision"),
    deployedAt: integer("deployed_at", { mode: "timestamp" }).notNull(),
    deployedBy: integer("deployed_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_deployment_records_version").on(
      table.deliveryVersionId,
      table.deployedAt,
      table.id
    ),
  ]
);

export const projectRepositories = sqliteTable(
  "project_repositories",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    provider: text("provider").notNull().default("github"),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    defaultBranch: text("default_branch").notNull().default("main"),
    directoryFilter: text("directory_filter"),
    status: text("status").notNull().default("active"),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
    lastError: text("last_error"),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_project_repositories_unique").on(
      table.projectId,
      table.provider,
      table.owner,
      table.name
    ),
  ]
);

export const externalEvents = sqliteTable(
  "external_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    repositoryId: integer("repository_id")
      .notNull()
      .references(() => projectRepositories.id),
    externalId: text("external_id").notNull(),
    eventType: text("event_type").notNull(),
    title: text("title").notNull(),
    url: text("url"),
    author: text("author"),
    sha: text("sha"),
    occurredAt: integer("occurred_at", { mode: "timestamp" }).notNull(),
    payloadJson: text("payload_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    linkStatus: text("link_status").notNull().default("unmatched"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_external_events_unique").on(
      table.repositoryId,
      table.externalId
    ),
    index("idx_external_events_inbox").on(
      table.projectId,
      table.linkStatus,
      table.id
    ),
  ]
);

export const githubEventLinks = sqliteTable(
  "github_event_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    externalEventId: integer("external_event_id")
      .notNull()
      .references(() => externalEvents.id),
    targetType: text("target_type").notNull(),
    targetId: integer("target_id").notNull(),
    relationType: text("relation_type").notNull().default("implements"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_github_event_link_unique").on(
      table.externalEventId,
      table.targetType,
      table.targetId,
      table.relationType
    ),
  ]
);

export const integrationSyncState = sqliteTable(
  "integration_sync_state",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    repositoryId: integer("repository_id")
      .notNull()
      .references(() => projectRepositories.id),
    cursor: text("cursor"),
    status: text("status").notNull().default("idle"),
    lastError: text("last_error"),
    lastStartedAt: integer("last_started_at", { mode: "timestamp" }),
    lastCompletedAt: integer("last_completed_at", { mode: "timestamp" }),
    version: integer("version").notNull().default(0),
  },
  table => [
    uniqueIndex("idx_integration_sync_repository").on(table.repositoryId),
  ]
);

export const decisions = sqliteTable(
  "decisions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    code: text("code").notNull(),
    title: text("title").notNull(),
    background: text("background"),
    problem: text("problem"),
    finalChoice: text("final_choice"),
    rationale: text("rationale"),
    status: text("status").notNull().default("proposed"),
    confirmationNote: text("confirmation_note"),
    confirmedBy: integer("confirmed_by").references(() => users.id),
    confirmedAt: integer("confirmed_at", { mode: "timestamp" }),
    supersededByDecisionId: integer("superseded_by_decision_id"),
    terminalReason: text("terminal_reason"),
    version: integer("version").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_decisions_project_code").on(table.projectId, table.code),
    index("idx_decisions_project_status").on(
      table.projectId,
      table.status,
      table.id
    ),
  ]
);

export const decisionOptions = sqliteTable(
  "decision_options",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    decisionId: integer("decision_id")
      .notNull()
      .references(() => decisions.id),
    title: text("title").notNull(),
    pros: text("pros"),
    cons: text("cons"),
    cost: text("cost"),
    risk: text("risk"),
    selected: integer("selected").notNull().default(0),
    rejectionReason: text("rejection_reason"),
    version: integer("version").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_decision_options_decision").on(table.decisionId, table.id),
  ]
);

export const evidenceLinks = sqliteTable(
  "evidence_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    entityType: text("entity_type").notNull(),
    entityId: integer("entity_id").notNull(),
    sourceDocumentId: integer("source_document_id")
      .notNull()
      .references(() => sourceDocuments.id),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_evidence_links_unique").on(
      table.entityType,
      table.entityId,
      table.sourceDocumentId
    ),
    index("idx_evidence_links_project").on(
      table.projectId,
      table.entityType,
      table.entityId
    ),
  ]
);

// ── POC Scenarios ───────────────────────────────────────

export const pocScenarios = sqliteTable("poc_scenarios", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  name: text("name").notNull(),
  goal: text("goal"),
  successCriteria: text("success_criteria", { mode: "json" })
    .notNull()
    .$type<string[]>()
    .default([]),
  steps: text("steps", { mode: "json" })
    .notNull()
    .$type<string[]>()
    .default([]),
  keyPoints: text("key_points", { mode: "json" })
    .notNull()
    .$type<string[]>()
    .default([]),
  likelyQuestions: text("likely_questions", { mode: "json" })
    .notNull()
    .$type<string[]>()
    .default([]),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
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
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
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
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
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
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── FAQ Items ───────────────────────────────────────────

export const faqItems = sqliteTable("faq_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  risk: text("risk").notNull().default("low"),
  needsInternalConfirmation: integer("needs_internal_confirmation")
    .notNull()
    .default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Risk Items ──────────────────────────────────────────

export const riskItems = sqliteTable("risk_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  risk: text("risk").notNull(),
  level: text("level").notNull().default("medium"),
  category: text("category").notNull().default("general"),
  mitigation: text("mitigation"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Stakeholders ────────────────────────────────────────

export const stakeholders = sqliteTable("stakeholders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  role: text("role").notNull(),
  speaker: text("speaker"),
  influence: text("influence").notNull().default("medium"),
  attitude: text("attitude"),
  concerns: text("concerns", { mode: "json" })
    .notNull()
    .$type<string[]>()
    .default([]),
  evidenceQuote: text("evidence_quote"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Open Questions ──────────────────────────────────────

export const openQuestions = sqliteTable("open_questions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  question: text("question").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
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
  startedAt: integer("started_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  completedAt: integer("completed_at", { mode: "timestamp" }),
});

// ── Stages (Customer Funnel) ────────────────────────────

export const stages = sqliteTable("stages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  order: integer("order").notNull().default(0),
  color: text("color").notNull().default("#94a3b8"),
  isDefault: integer("is_default").notNull().default(0),
  stageType: text("stage_type").notNull().default("opportunity"), // opportunity / project
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Customer Stage History ──────────────────────────────

export const customerStageHistory = sqliteTable("customer_stage_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  fromStageId: integer("from_stage_id"),
  toStageId: integer("to_stage_id").notNull(),
  changedAt: integer("changed_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  changedBy: integer("changed_by"),
  note: text("note"),
});

// ── Weekly Progress ─────────────────────────────────────

export const weeklyProgress = sqliteTable("weekly_progress", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  projectId: integer("project_id"),
  weekStart: text("week_start").notNull(),
  customerDynamic: text("customer_dynamic"),
  ourAction: text("our_action"),
  nextPlan: text("next_plan"),
  blockers: text("blockers"),
  resolution: text("resolution"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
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
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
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
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Milestones ──────────────────────────────────────────

export const milestones = sqliteTable("milestones", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(),
  customerGroupId: integer("customer_group_id"),
  projectId: integer("project_id"),
  type: text("type").notNull().default("milestone"),
  title: text("title").notNull(),
  date: text("date").notNull(),
  status: text("status").notNull().default("upcoming"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Weekly Reports (AI-generated team weekly report) ────

export const weeklyReports = sqliteTable("weekly_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  weekStart: text("week_start").notNull(),
  title: text("title"),
  content: text("content", { mode: "json" })
    .notNull()
    .$type<Record<string, unknown>>(),
  rawContent: text("raw_content", { mode: "json" }).$type<
    Record<string, unknown>
  >(),
  aggregatedData: text("aggregated_data", { mode: "json" }).$type<
    Record<string, unknown>
  >(),
  status: text("status").notNull().default("draft"),
  createdBy: integer("created_by"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Transcripts（拜访原稿存储，v2.1 新增）────────────────
// 后端 AI 分析的原材料；一次拜访一份原稿

export const transcripts = sqliteTable("transcripts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull().unique(),
  content: text("content").notNull(),
  segmentsJson: text("segments_json", { mode: "json" }).$type<
    unknown[] | null
  >(),
  source: text("source").notNull().default("upload"), // upload（录音转写）/ paste（手动粘贴）
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Action Items（承诺/行动事项，v2.1 新增）───────────────
// 事实状态（status）与 AI 建议（proposed_*）物理分离

export const actionItems = sqliteTable("action_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerGroupId: integer("customer_group_id").notNull(),
  projectId: integer("project_id"),
  sourceVisitId: integer("source_visit_id").notNull(), // 提出承诺的那次拜访（customers.id）
  sourceSummaryId: integer("source_summary_id"), // 由哪版总结抽取
  fingerprint: text("fingerprint").notNull().unique(), // 去重指纹：groupId + owner + 规范化内容 + sourceVisitId
  content: text("content").notNull(),
  owner: text("owner").notNull(), // customer / us
  dueDate: text("due_date"),
  // 团队协同字段：负责人必须来自 approved users。
  assigneeUserId: integer("assignee_user_id"),
  assignedBy: integer("assigned_by"),
  assignedAt: integer("assigned_at", { mode: "timestamp" }),
  priority: text("priority").notNull().default("normal"), // high / medium / normal
  notes: text("notes"),
  sourceType: text("source_type").notNull().default("visit_commitment"),
  sourceRefId: integer("source_ref_id"),
  createdBy: integer("created_by"),
  completedAt: integer("completed_at", { mode: "timestamp" }),
  version: integer("version").notNull().default(0),
  // 事实状态（只有人和系统规则能改）：open / in_progress / done / cancelled / unknown
  status: text("status").notNull().default("open"),
  statusSource: text("status_source").notNull().default("ai"), // ai / human
  // AI 建议（不直接生效，待人工确认）
  proposedStatus: text("proposed_status"),
  proposedEvidence: text("proposed_evidence"),
  proposedAssigneeRole: text("proposed_assignee_role"),
  proposedPriority: text("proposed_priority"),
  assignmentProposalReason: text("assignment_proposal_reason"),
  proposalSummaryId: integer("proposal_summary_id"),
  confirmedBy: integer("confirmed_by"),
  confirmedAt: integer("confirmed_at", { mode: "timestamp" }),
  // 证据：引文 + 原稿字符偏移（后端反向搜索定位）
  evidenceQuote: text("evidence_quote"),
  evidenceStart: integer("evidence_start"),
  evidenceEnd: integer("evidence_end"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Business State History（商机/项目标签转换审计）──────────

export const businessStateHistory = sqliteTable("business_state_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerGroupId: integer("customer_group_id").notNull(),
  fromState: text("from_state").notNull(),
  toState: text("to_state").notNull(),
  fromStageId: integer("from_stage_id"),
  toStageId: integer("to_stage_id"),
  changedBy: integer("changed_by").notNull(),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Customer Group Role Assignments（客户组角色到系统用户）──

export const groupRoleAssignments = sqliteTable("group_role_assignments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerGroupId: integer("customer_group_id").notNull(),
  role: text("role").notNull(), // sales / technical / project_manager
  userId: integer("user_id").notNull(),
  updatedBy: integer("updated_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Action Item Events（任务变更审计，不做物理删除）────────

export const actionItemEvents = sqliteTable("action_item_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actionItemId: integer("action_item_id").notNull(),
  eventType: text("event_type").notNull(),
  oldValueJson: text("old_value_json", { mode: "json" }).$type<Record<
    string,
    unknown
  > | null>(),
  newValueJson: text("new_value_json", { mode: "json" }).$type<Record<
    string,
    unknown
  > | null>(),
  createdBy: integer("created_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── AI Extraction Candidates（AI建议先审核，再进入正式业务表）──

export const extractionCandidates = sqliteTable(
  "extraction_candidates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    candidateType: text("candidate_type").notNull(),
    operation: text("operation").notNull(),
    customerGroupId: integer("customer_group_id").notNull(),
    sourceVisitId: integer("source_visit_id").notNull(),
    sourceSummaryId: integer("source_summary_id").notNull(),
    targetEntityId: integer("target_entity_id"),
    payloadVersion: integer("payload_version").notNull(),
    payloadJson: text("payload_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    evidenceQuote: text("evidence_quote").notNull(),
    evidenceStart: integer("evidence_start"),
    evidenceEnd: integer("evidence_end"),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("pending"),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    reviewedBy: integer("reviewed_by"),
    reviewedAt: integer("reviewed_at", { mode: "timestamp" }),
    reviewReason: text("review_reason"),
    acceptedEntityType: text("accepted_entity_type"),
    acceptedEntityId: integer("accepted_entity_id"),
    version: integer("version").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_extraction_candidates_dedupe").on(table.dedupeKey),
    index("idx_extraction_candidates_inbox").on(
      table.customerGroupId,
      table.status,
      table.id
    ),
    index("idx_extraction_candidates_visit").on(
      table.sourceVisitId,
      table.status,
      table.id
    ),
  ]
);

// ── Audit Logs（安全与关键业务操作的统一审计）─────────────

export const auditLogs = sqliteTable("audit_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actorUserId: integer("actor_user_id"),
  entityType: text("entity_type").notNull(),
  entityId: integer("entity_id").notNull(),
  action: text("action").notNull(),
  beforeJson: text("before_json", { mode: "json" }).$type<Record<
    string,
    unknown
  > | null>(),
  afterJson: text("after_json", { mode: "json" }).$type<Record<
    string,
    unknown
  > | null>(),
  source: text("source").notNull().default("human"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Durable Outbox and Background Jobs ─────────────────

export const domainOutbox = sqliteTable(
  "domain_outbox",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: integer("aggregate_id").notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    uniqueKey: text("unique_key").notNull(),
    payloadJson: text("payload_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(8),
    availableAt: integer("available_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    lockedAt: integer("locked_at", { mode: "timestamp" }),
    runToken: text("run_token"),
    lastError: text("last_error"),
    processedAt: integer("processed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_domain_outbox_unique_key").on(table.uniqueKey),
    index("idx_domain_outbox_claim").on(
      table.status,
      table.availableAt,
      table.id
    ),
    index("idx_domain_outbox_aggregate").on(
      table.aggregateType,
      table.aggregateId,
      table.aggregateVersion
    ),
  ]
);

export const backgroundJobs = sqliteTable(
  "background_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobType: text("job_type").notNull(),
    businessKey: text("business_key").notNull(),
    payloadJson: text("payload_json", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>(),
    resultJson: text("result_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    status: text("status").notNull().default("pending"),
    progress: integer("progress").notNull().default(0),
    step: text("step").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    availableAt: integer("available_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    lockedAt: integer("locked_at", { mode: "timestamp" }),
    runToken: text("run_token"),
    lastError: text("last_error"),
    createdBy: integer("created_by").references(() => users.id),
    completedAt: integer("completed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_background_jobs_business_key").on(table.businessKey),
    index("idx_background_jobs_claim").on(
      table.status,
      table.availableAt,
      table.id
    ),
    index("idx_background_jobs_type_status").on(
      table.jobType,
      table.status,
      table.id
    ),
  ]
);

// ── Knowledge Chunks（可信知识问答检索源；FTS5 索引由迁移脚本创建）──

export const knowledgeChunks = sqliteTable("knowledge_chunks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceKey: text("source_key").notNull().unique(),
  sourceType: text("source_type").notNull(),
  sourceId: integer("source_id").notNull(),
  chunkIndex: integer("chunk_index").notNull().default(0),
  customerGroupId: integer("customer_group_id"),
  customerId: integer("customer_id"),
  customerName: text("customer_name"),
  title: text("title").notNull(),
  content: text("content").notNull(),
  contentHash: text("content_hash").notNull(),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp" }),
  indexedAt: integer("indexed_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  visibility: text("visibility").notNull().default("internal"),
});

// ── Visit Summaries（拜访总结，版本化 + 过期检测，v2.1 新增）

export const visitSummaries = sqliteTable("visit_summaries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: integer("customer_id").notNull(), // 本次拜访（customers.id）
  version: integer("version").notNull().default(1),
  isCurrent: integer("is_current").notNull().default(1),
  summaryJson: text("summary_json", { mode: "json" })
    .notNull()
    .$type<Record<string, unknown>>(),
  deltaJson: text("delta_json", { mode: "json" }).$type<Record<
    string,
    unknown
  > | null>(),
  promptVersion: text("prompt_version").notNull(),
  model: text("model").notNull(),
  inputHash: text("input_hash").notNull(), // 输入指纹：输入变化 → stale
  stale: integer("stale").notNull().default(0),
  status: text("status").notNull().default("done"), // done / failed
  errorMsg: text("error_msg"),
  confirmState: text("confirm_state").notNull().default("ai_generated"), // ai_generated / human_confirmed / human_edited
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Visit Briefs（拜访前简报，v2.1 新增）─────────────────

export const visitBriefs = sqliteTable("visit_briefs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerGroupId: integer("customer_group_id").notNull(),
  version: integer("version").notNull().default(1),
  isCurrent: integer("is_current").notNull().default(1),
  briefJson: text("brief_json", { mode: "json" })
    .notNull()
    .$type<Record<string, unknown>>(),
  notes: text("notes"), // 人工备注
  promptVersion: text("prompt_version").notNull(),
  model: text("model").notNull(),
  status: text("status").notNull().default("done"),
  errorMsg: text("error_msg"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── Analysis Tasks（AI 分析异步任务，v2.1 新增）──────────
// 套用 generate_tasks 的成熟模式：创建 → 轮询 status

export const analysisTasks = sqliteTable("analysis_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type").notNull(), // visit_analysis / visit_brief
  customerId: integer("customer_id"), // visit_analysis 用（拜访）
  customerGroupId: integer("customer_group_id"), // visit_brief 用（客户分组）
  status: text("status").notNull().default("pending"), // pending / running / done / failed
  progress: integer("progress").notNull().default(0),
  step: text("step").notNull().default("idle"),
  resultId: integer("result_id"), // 产物 ID（visit_summaries.id 或 visit_briefs.id）
  errorMsg: text("error_msg"),
  // 已失败的执行次数；达到上限后保持 failed，等待人工重试。
  retryCount: integer("retry_count").notNull().default(0),
  createdBy: integer("created_by"),
  version: integer("version").notNull().default(0),
  startedAt: integer("started_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
  completedAt: integer("completed_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// ── 记忆AI 报价系统（2026-11 新增）────────────────────
// 价目表按版本沉淀；报价修订不可变；每个操作写入 quote_events，历史过程可追溯。

export const quotePriceBooks = sqliteTable(
  "quote_price_books",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"), // draft / active / retired
    currency: text("currency").notNull().default("CNY"),
    rulesJson: text("rules_json", { mode: "json" })
      .notNull()
      .$type<import("../contracts/quote").PriceBookRules>(),
    contentHash: text("content_hash").notNull(),
    note: text("note"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    activatedAt: integer("activated_at", { mode: "timestamp" }),
    retiredAt: integer("retired_at", { mode: "timestamp" }),
  },
  table => [
    uniqueIndex("idx_quote_price_books_name_version").on(
      table.name,
      table.version
    ),
    index("idx_quote_price_books_status").on(table.status, table.id),
  ]
);

export const quotes = sqliteTable(
  "quotes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    quoteNo: text("quote_no").notNull().unique(),
    title: text("title").notNull(),
    customerName: text("customer_name").notNull(),
    customerGroupId: integer("customer_group_id"),
    projectId: integer("project_id"),
    ownerUserId: integer("owner_user_id")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("draft"),
    currency: text("currency").notNull().default("CNY"),
    presentationJson: text("presentation_json", { mode: "json" })
      .$type<import("../contracts/quote").QuotePresentation>(),
    currentRevisionNo: integer("current_revision_no").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    // 软删除（回收站）：只对「草稿 / 测算中」开放；物理记录与修订版本全部保留。
    deletedAt: integer("deleted_at", { mode: "timestamp" }),
    deletedBy: integer("deleted_by").references(() => users.id),
    deletedFromStatus: text("deleted_from_status"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_quotes_owner").on(table.ownerUserId, table.id),
    index("idx_quotes_status").on(table.status, table.id),
    index("idx_quotes_deleted").on(table.deletedAt, table.id),
  ]
);

export const quoteRevisions = sqliteTable(
  "quote_revisions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => quotes.id),
    revisionNo: integer("revision_no").notNull(),
    priceBookId: integer("price_book_id")
      .notNull()
      .references(() => quotePriceBooks.id),
    priceBookVersion: integer("price_book_version").notNull(),
    priceBookHash: text("price_book_hash").notNull(),
    pricingVersion: text("pricing_version").notNull(),
    inputJson: text("input_json", { mode: "json" })
      .notNull()
      .$type<import("../contracts/quote").QuoteConfig>(),
    breakdownJson: text("breakdown_json", { mode: "json" })
      .notNull()
      .$type<import("../contracts/quote").QuoteBreakdown>(),
    subtotalCents: integer("subtotal_cents").notNull(),
    discountCents: integer("discount_cents").notNull(),
    taxCents: integer("tax_cents").notNull(),
    totalCents: integer("total_cents").notNull(),
    contentHash: text("content_hash").notNull(),
    changeNote: text("change_note"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    uniqueIndex("idx_quote_revisions_no").on(table.quoteId, table.revisionNo),
    index("idx_quote_revisions_created").on(table.quoteId, table.createdAt),
  ]
);

export const quoteEvents = sqliteTable(
  "quote_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => quotes.id),
    revisionNo: integer("revision_no"),
    eventType: text("event_type").notNull(), // created / revised / calculated / status_changed / exported / noted
    summary: text("summary").notNull(),
    metadataJson: text("metadata_json", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    actorUserId: integer("actor_user_id").references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [index("idx_quote_events_timeline").on(table.quoteId, table.id)]
);

// ── 报价经验与结果记录（轻量记忆）──────────────
// 保存报价反馈、成交/丢单原因，供后续报价检索；SQLite 即权威数据源。

export const quoteMemoryNotes = sqliteTable(
  "quote_memory_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => quotes.id),
    revisionNo: integer("revision_no"),
    kind: text("kind").notNull(), // feedback / outcome
    content: text("content").notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_quote_memory_quote").on(table.quoteId, table.id),
  ]
);

// ── 结项复盘自进化（2026-11 新增）────────────────────
// 录入「报价人天 vs 实际消耗人天」，按偏差率反向校准估期复杂度系数 calibrated_boost。

export const quoteRetroSamples = sqliteTable(
  "quote_retro_samples",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    project: text("project").notNull(),
    quotedDays: real("quoted_days").notNull(),
    actualDays: real("actual_days").notNull(),
    note: text("note"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(
      () => new Date()
    ),
  },
  table => [
    index("idx_quote_retro_created").on(table.createdAt),
  ]
);

export const quoteSettings = sqliteTable("quote_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(
    () => new Date()
  ),
});

// Ordered stack and durable receipts for recovering an acknowledged or lost save.
export const projectTechStacks = sqliteTable("project_tech_stacks", {
  projectId: integer("project_id").primaryKey().references(() => projects.id),
  version: integer("version").notNull(),
  rowsJson: text("rows_json").notNull(),
});

export const projectTechStackOperations = sqliteTable(
  "project_tech_stack_operations",
  {
    projectId: integer("project_id").notNull().references(() => projects.id),
    actorId: integer("actor_id").notNull().references(() => users.id),
    operationId: text("operation_id").notNull(),
    expectedVersion: integer("expected_version").notNull(),
    payloadHash: text("payload_hash").notNull(),
  },
  table => [primaryKey({ columns: [table.projectId, table.actorId, table.operationId] })]
);

export const projectTaskCollaborators = sqliteTable(
  "project_task_collaborators",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id),
    taskId: integer("task_id").notNull().references(() => projectPlanItems.id),
    userId: integer("user_id").notNull().references(() => users.id),
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  },
  table => [
    uniqueIndex("idx_project_task_collaborator_unique").on(table.taskId, table.userId),
    index("idx_project_task_collaborator_project").on(table.projectId, table.taskId),
  ]
);

export const projectRiskCollaborators = sqliteTable(
  "project_risk_collaborators",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id),
    riskId: integer("risk_id").notNull().references(() => projectRisks.id),
    userId: integer("user_id").notNull().references(() => users.id),
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  },
  table => [
    uniqueIndex("idx_project_risk_collaborator_unique").on(table.riskId, table.userId),
    index("idx_project_risk_collaborator_project").on(table.projectId, table.riskId),
  ]
);
