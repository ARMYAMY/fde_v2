import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import * as schema from "@db/schema";
import { ProjectAiCandidateSchema } from "@contracts/projectMemoryAi";

// Exercise real routers and transactions against a private in-memory database.
// No model, file upload, production connection or background worker is started.
vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      featureProjectSpace: true,
      featureProjectMemoryWrite: true,
      featureProjectMemoryAi: true,
      featureProjectAiOrganizer: true,
      featureProjectPlan: true,
      featureProjectDelivery: true,
      featureProjectTimelineDigest: true,
      projectMemoryAiAudience: "owners",
    },
  };
});

import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";
import {
  candidateDedupeKey,
  handleCandidateExtractJob,
} from "./projectMemoryAi";
import * as llm from "../lib/llm";

const db = getDb();
const sqlite = getSqliteClient();
const evidenceQuote =
  "内部会议原文：附件缺失字段保持为空，先完成验证，再由客户确认。";
const when = new Date("2026-10-21T02:00:00Z");

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(
    Object.fromEntries(
      Object.entries(schema).filter(([name]) => name !== "evidenceLinks")
    )
  );
  for (const statement of await generateSQLiteMigration(empty, current))
    sqlite.exec(statement);
  // Use the shipped migration, including its CHECK constraint. ORM-only test
  // databases omitted this production restriction and hid cross-type failures.
  const migration = readFileSync(
    new URL("../../db/migrate-workspace-memory.ts", import.meta.url),
    "utf8"
  );
  const evidenceSql = migration.match(
    /CREATE TABLE IF NOT EXISTS evidence_links \([\s\S]*?\n {4}\);[\s\S]*?CREATE INDEX IF NOT EXISTS idx_evidence_links_project[^;]*;/
  )?.[0];
  if (!evidenceSql)
    throw new Error("Production evidence migration fixture is missing");
  sqlite.exec(evidenceSql);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT workflow_test"));
afterEach(() =>
  sqlite.exec("ROLLBACK TO workflow_test; RELEASE workflow_test")
);
afterAll(() => sqlite.close());

function fixture() {
  const makeUser = (username: string) =>
    db
      .insert(schema.users)
      .values({
        username,
        passwordHash: "test-no-login",
        displayName: username,
        status: "approved",
      })
      .returning()
      .get();
  const owner = makeUser("test-owner");
  const member = makeUser("test-member");
  const viewer = makeUser("test-viewer");
  const group = db
    .insert(schema.customerGroups)
    .values({ name: "隔离验收客户", normalizedName: "isolated" })
    .returning()
    .get();
  const project = db
    .insert(schema.projects)
    .values({
      code: "TEST-001",
      name: "隔离验收项目",
      customerGroupId: group.id,
      ownerUserId: owner.id,
    })
    .returning()
    .get();
  for (const user of [owner, member])
    db.insert(schema.projectMembers)
      .values({
        projectId: project.id,
        userId: user.id,
        role: "developer",
        createdBy: owner.id,
      })
      .run();
  const source = db
    .insert(schema.sourceDocuments)
    .values({
      projectId: project.id,
      customerGroupId: group.id,
      sourceType: "meeting",
      title: "测试会议",
      contentText: evidenceQuote,
      occurredAt: when,
      createdBy: member.id,
    })
    .returning()
    .get();
  db.insert(schema.sourceDocumentExtractions)
    .values({
      sourceDocumentId: source.id,
      status: "ready",
      parserType: "text",
      parserVersion: "test",
      contentText: evidenceQuote,
    })
    .run();
  const run = db
    .insert(schema.projectAiRuns)
    .values({
      projectId: project.id,
      sourceScopeJson: [source.id],
      model: "test-fixture-no-ai-call",
      promptVersion: "test",
      inputHash: "test-input",
      status: "done",
      baseMemoryRevision: 0,
      createdBy: owner.id,
      createdAt: when,
    })
    .returning()
    .get();
  const caller = (user: typeof owner) =>
    appRouter.createCaller({
      req: new Request("http://isolated.test"),
      resHeaders: new Headers(),
      user,
    });
  const add = (fields: Record<string, unknown>) => {
    const payload = ProjectAiCandidateSchema.parse({
      version: 1,
      sourceDocumentId: source.id,
      evidenceQuote,
      evidenceLocator: { kind: "text", start: 0, end: evidenceQuote.length },
      ...fields,
    });
    const candidate = db
      .insert(schema.projectAiCandidates)
      .values({
        projectId: project.id,
        aiRunId: run.id,
        candidateType: payload.type,
        operationType: payload.operation ?? "create",
        payloadJson: { ...payload },
        candidateKey: payload.candidateKey,
        dependencyKeysJson: payload.dependsOnKeys,
        sourceDocumentId: source.id,
        evidenceQuote,
        evidenceLocatorJson: { ...payload.evidenceLocator },
        dedupeKey: candidateDedupeKey(project.id, payload),
      })
      .returning()
      .get();
    return {
      candidateId: candidate.id,
      expectedVersion: 0,
      targetMode: "confirm" as const,
    };
  };
  const batch = (
    items: Array<
      ReturnType<typeof add> & {
        editedPayload?: Record<string, unknown>;
        ownerUserId?: number;
      }
    >
  ) => ({
    projectId: project.id,
    aiRunId: run.id,
    expectedMemoryRevision: 0,
    items,
  });
  return {
    owner,
    member,
    viewer,
    group,
    project,
    source,
    run,
    ownerApi: caller(owner),
    memberApi: caller(member),
    viewerApi: caller(viewer),
    add,
    batch,
  };
}

const requirement = {
  type: "requirement",
  title: "缺失字段留空",
  customerStatement: "不推测",
  businessValue: "减少错误",
  priority: "high",
  candidateKey: "req",
};
const phase = {
  type: "plan_phase",
  title: "验证阶段",
  description: null,
  plannedStartDate: null,
  plannedEndDate: null,
  expectedOutcome: "形成验证结论",
  candidateKey: "phase",
};
const task = {
  type: "action_item",
  title: "验证缺失字段",
  description: null,
  priority: "high",
  dueDate: null,
  suggestedOwnerName: null,
  phaseCandidateKey: "phase",
  requirementCandidateKeys: ["req"],
  dependsOnKeys: ["phase", "req"],
};

function snapshot() {
  return Object.fromEntries(
    [
      "projects",
      "requirements",
      "decisions",
      "project_plan_items",
      "project_progress_updates",
      "project_risks",
      "project_stakeholders",
      "delivery_versions",
      "evidence_links",
      "project_events",
      "audit_logs",
      "domain_outbox",
      "background_jobs",
      "project_ai_candidates",
    ].map(table => [
      table,
      sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ])
  );
}

describe("AI project review workflow on isolated SQLite", () => {
  function nextRun(f: ReturnType<typeof fixture>, status = "done") {
    return db
      .insert(schema.projectAiRuns)
      .values({
        projectId: f.project.id,
        sourceScopeJson: [f.source.id],
        model: "test-no-model-call",
        promptVersion: "test-next-batch",
        inputHash: "next-batch",
        status,
        baseMemoryRevision: 0,
        createdBy: f.owner.id,
        createdAt: new Date("2026-10-23T03:00:00Z"),
      })
      .returning()
      .get();
  }

  function addInRun(
    f: ReturnType<typeof fixture>,
    runId: number,
    title: string
  ) {
    const item = f.add({ ...requirement, title });
    db.update(schema.projectAiCandidates)
      .set({ aiRunId: runId })
      .where(eq(schema.projectAiCandidates.id, item.candidateId))
      .run();
    return item;
  }

  it("defaults to the newest run and separates historical and type counts without mutating data", async () => {
    const f = fixture();
    f.add(requirement);
    f.add({ ...requirement, title: "历史待审能力" });
    const recent = nextRun(f);
    const current = addInRun(f, recent.id, "本次业务能力");
    const before = snapshot();
    const originalCandidates = db
      .select()
      .from(schema.projectAiCandidates)
      .all();
    const latest = await f.ownerApi.projectMemory.aiReviewQueue({
      projectId: f.project.id,
    });
    expect(latest.scope).toBe("latest");
    expect(latest.latestRunId).toBe(recent.id);
    expect(latest.items.map(item => item.id)).toEqual([current.candidateId]);
    expect(latest.total).toBe(1);
    expect(latest.counts.requirement).toBe(1);
    expect(latest.latestPending).toBe(1);
    expect(latest.historicalPending).toBe(2);
    const history = await f.ownerApi.projectMemory.aiReviewQueue({
      projectId: f.project.id,
      scope: "history",
    });
    expect(history.total).toBe(2);
    expect(history.items.every(item => item.aiRunId === f.run.id)).toBe(true);
    const filtered = await f.ownerApi.projectMemory.aiReviewQueue({
      projectId: f.project.id,
      type: "decision",
    });
    expect(filtered.items).toHaveLength(0);
    expect(filtered.total).toBe(1);
    expect(filtered.counts.decision).toBe(0);
    expect(latest.items[0].evidenceQuote).toBeUndefined();
    expect(latest.items[0].payloadJson).not.toHaveProperty("evidenceQuote");
    expect(history.items[0].evidenceQuote).toBeUndefined();
    expect(snapshot()).toEqual(before);
    expect(db.select().from(schema.projectAiCandidates).all()).toEqual(
      originalCandidates
    );
  });

  it.each(["done", "running", "failed", "waiting_review"])(
    "does not backfill old candidates when the latest %s run has no suggestions",
    async status => {
      const f = fixture();
      f.add(requirement);
      const recent = nextRun(f, status);
      const result = await f.ownerApi.projectMemory.aiReviewQueue({
        projectId: f.project.id,
      });
      expect(result.latestRunId).toBe(recent.id);
      expect(result.items).toHaveLength(0);
      expect(result.latestPending).toBe(0);
      expect(result.historicalPending).toBe(1);
      expect(result.runs[0].status).toBe(status);
    }
  );

  it("keeps a fully processed current run current, and retains historical pending items", async () => {
    const f = fixture();
    f.add(requirement);
    const recent = nextRun(f);
    const item = addInRun(f, recent.id, "已审阅能力");
    db.update(schema.projectAiCandidates)
      .set({ status: "rejected", reviewReason: "测试拒绝理由" })
      .where(eq(schema.projectAiCandidates.id, item.candidateId))
      .run();
    const result = await f.ownerApi.projectMemory.aiReviewQueue({
      projectId: f.project.id,
    });
    expect(result.items).toHaveLength(0);
    expect(result.runs[0].processedCount).toBe(1);
    expect(result.historicalPending).toBe(1);
    const processed = await f.ownerApi.projectMemory.aiReviewQueue({
      projectId: f.project.id,
      view: "processed",
    });
    expect(processed.items.map(v => v.id)).toEqual([item.candidateId]);
    expect(processed.processedTotal).toBe(1);
  });

  it("paginates historical suggestions without repeats, losses or changing totals", async () => {
    const f = fixture();
    const old = Array.from({ length: 5 }, (_, i) =>
      f.add({ ...requirement, title: `历史能力${i}` })
    );
    nextRun(f);
    const ids: number[] = [];
    let cursor: number | undefined;
    do {
      const page = await f.ownerApi.projectMemory.aiReviewQueue({
        projectId: f.project.id,
        scope: "history",
        aiRunId: f.run.id,
        limit: 2,
        cursor,
      });
      expect(page.total).toBe(5);
      ids.push(...page.items.map(item => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toEqual(old.map(item => item.candidateId).reverse());
    expect(new Set(ids).size).toBe(5);
  });

  it("checks project membership and rejects batch IDs from a different project or scope", async () => {
    const f = fixture();
    f.add(requirement);
    const recent = nextRun(f);
    await expect(
      f.viewerApi.projectMemory.aiReviewQueue({ projectId: f.project.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.ownerApi.projectMemory.aiReviewQueue({
        projectId: f.project.id,
        scope: "history",
        aiRunId: recent.id,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const other = db
      .insert(schema.projects)
      .values({
        code: "TEST-OTHER",
        name: "其他隔离项目",
        customerGroupId: f.group.id,
        ownerUserId: f.owner.id,
      })
      .returning()
      .get();
    const foreign = db
      .insert(schema.projectAiRuns)
      .values({
        projectId: other.id,
        sourceScopeJson: [],
        model: "test",
        promptVersion: "test",
        inputHash: "other",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    await expect(
      f.ownerApi.projectMemory.aiReviewQueue({
        projectId: f.project.id,
        scope: "history",
        aiRunId: foreign.id,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects mixed-run and stale single-type bulk review without partial writes", async () => {
    const f = fixture();
    const old = f.add(requirement);
    const recent = nextRun(f);
    const current = addInRun(f, recent.id, "本次业务能力");
    const before = snapshot();
    await expect(
      f.ownerApi.projectMemory.batchAcceptAiCandidates({
        projectId: f.project.id,
        type: "requirement",
        items: [old, current],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(snapshot()).toEqual(before);
    db.update(schema.projects)
      .set({ version: 1, memoryRevision: 1 })
      .where(eq(schema.projects.id, f.project.id))
      .run();
    const staleBefore = snapshot();
    await expect(
      f.ownerApi.projectMemory.batchAcceptAiCandidates({
        projectId: f.project.id,
        type: "requirement",
        items: [current],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(staleBefore);
  });

  it("supplies pending requirements as non-formal comparison context during extraction", async () => {
    const f = fixture();
    const old = f.add(requirement);
    const recent = nextRun(f);
    const spy = vi.spyOn(llm, "chatJson").mockResolvedValue({ candidates: [] });
    try {
      await handleCandidateExtractJob({ aiRunId: recent.id }, async () => true);
      const [messages] = spy.mock.calls[0];
      expect(messages[0].content).toContain("可独立验收");
      expect(messages[1].content).toContain("PENDING REQUIREMENT SUGGESTIONS");
      expect(messages[1].content).toContain(
        `"pendingCandidateId":${old.candidateId}`
      );
      expect(messages[1].content).toContain("pending_not_formal");
      const rows = db.select().from(schema.projectAiCandidates).all();
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("pending");
    } finally {
      spy.mockRestore();
    }
  });

  it("writes all nine types, links tasks and deliveries, groups progress and remains manually editable", async () => {
    const f = fixture();
    expect(() =>
      db
        .insert(schema.evidenceLinks)
        .values({
          projectId: f.project.id,
          entityType: "project",
          entityId: f.project.id,
          sourceDocumentId: f.source.id,
          createdBy: f.owner.id,
        })
        .run()
    ).toThrow(/CHECK constraint/);
    const items = [
      f.add({
        type: "project_profile",
        background: "会议背景",
        objective: "减少错误",
        scope: "附件",
        currentSituation: "验证中",
      }),
      f.add(requirement),
      f.add({
        type: "decision",
        title: "缺失字段不推测",
        problem: "避免编造",
        finalChoice: "返回空值",
        rationale: "会议明确要求",
        options: [
          {
            title: "推测补全",
            pros: null,
            cons: "可能错误",
            rejectionReason: "禁止编造",
          },
        ],
      }),
      f.add(phase),
      f.add(task),
      f.add({
        type: "progress_update",
        title: "首轮验证",
        completedItems: "整理需求",
        inProgressItems: "测试",
        blockers: null,
        nextSteps: "客户确认",
        occurredAt: when.toISOString(),
      }),
      f.add({
        type: "risk",
        description: "字段错误",
        impact: "影响清关",
        likelihood: "high",
        mitigation: "人工复核",
      }),
      f.add({
        type: "stakeholder",
        name: "测试联系人",
        title: "业务负责人",
        projectRole: "客户代表",
        concerns: "准确性",
        influence: "high",
        attitude: "neutral",
      }),
      f.add({
        type: "delivery_draft",
        versionNo: "V0.1",
        name: "验证版",
        scope: "附件验证",
        plannedReleaseDate: null,
        knownIssues: null,
        requirementCandidateKeys: ["req"],
        artifacts: [
          {
            artifactType: "document",
            name: "验证说明",
            externalUrl: null,
            description: null,
          },
        ],
      }),
    ].reverse();
    const input = f.batch(
      items.map(item => ({ ...item, ownerUserId: f.member.id }))
    );
    expect(
      (await f.ownerApi.projectMemory.previewAiReviewBatch(input)).selectedCount
    ).toBe(9);
    const accepted = await f.ownerApi.projectMemory.commitAiReviewBatch(input);
    expect(accepted.results).toHaveLength(9);
    const project = db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, f.project.id))
      .get()!;
    expect(project.objective).toBe("减少错误");
    expect(project.memoryRevision).toBe(9);
    const req = db.select().from(schema.requirements).get()!;
    const plan = await f.ownerApi.projectPlan.list({ projectId: project.id });
    expect(plan.phases[0].tasks[0].ownerUserId).toBe(f.member.id);
    expect(
      (await f.memberApi.projectPlan.myTasks({ assignedByMe: false })).some(
        row => row.id === plan.phases[0].tasks[0].id
      )
    ).toBe(true);
    expect(
      db.select().from(schema.projectTaskRequirementLinks).get()?.requirementId
    ).toBe(req.id);
    expect(
      db.select().from(schema.deliveryRequirementLinks).get()?.requirementId
    ).toBe(req.id);
    expect(
      (
        await f.ownerApi.projectMemory.progressTimeline({
          projectId: project.id,
        })
      ).items
    ).toHaveLength(1);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(9);
    expect(db.select().from(schema.domainOutbox).all()).toHaveLength(9);
    expect(db.select().from(schema.evidenceLinks).all()).toHaveLength(2);
    const evidenceRows = db.select().from(schema.projectAiCandidates).all();
    expect(evidenceRows).toHaveLength(9);
    for (const result of accepted.results) {
      const row = evidenceRows.find(
        candidate => candidate.id === result.candidateId
      )!;
      expect(row.status).toBe("accepted");
      expect(row.acceptedEntityType).toBe(result.entityType);
      expect(row.acceptedEntityId).toBe(result.entityId);
      expect(row.sourceDocumentId).toBe(f.source.id);
      expect(row.evidenceQuote).toBe(evidenceQuote);
      expect(
        (
          await f.ownerApi.projectMemory.aiCandidateEvidence({
            candidateId: row.id,
          })
        ).evidenceQuote
      ).toBe(evidenceQuote);
    }
    expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
    await f.ownerApi.requirement.update({
      requirementId: req.id,
      expectedVersion: req.version,
      expectedProjectVersion: project.version,
      title: "人工修改后的需求",
      changeReason: "验收修订",
    });
    expect(
      (await f.ownerApi.requirement.get({ requirementId: req.id })).title
    ).toBe("人工修改后的需求");
    expect(db.select().from(schema.requirementRevisions).all()).toHaveLength(1);
    expect(sqlite.pragma("quick_check", { simple: true })).toBe("ok");
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  });

  it("rejects repeated and stale submissions without additional writes", async () => {
    const f = fixture();
    const input = f.batch([f.add(requirement)]);
    await f.ownerApi.projectMemory.commitAiReviewBatch(input);
    const before = snapshot();
    await expect(
      f.ownerApi.projectMemory.commitAiReviewBatch(input)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(before);
  });

  it("writes the reviewed title and fields while preserving the original source evidence", async () => {
    const f = fixture();
    const item = f.add(requirement);
    const input = f.batch([
      {
        ...item,
        editedPayload: {
          title: "审核人修改后的名称",
          businessValue: "审核人补充的价值",
          sourceDocumentId: 999,
          evidenceQuote: "伪造证据",
        },
      },
    ]);
    await f.ownerApi.projectMemory.previewAiReviewBatch(input);
    await f.ownerApi.projectMemory.commitAiReviewBatch(input);
    const row = db.select().from(schema.requirements).get()!;
    expect(row.title).toBe("审核人修改后的名称");
    expect(row.businessValue).toBe("审核人补充的价值");
    const accepted = db.select().from(schema.projectAiCandidates).get()!;
    expect(accepted.sourceDocumentId).toBe(f.source.id);
    expect(accepted.evidenceQuote).toBe(evidenceQuote);
  });

  it("rolls back every write when a later candidate cannot be accepted", async () => {
    const f = fixture();
    sqlite.exec(`CREATE TRIGGER simulated_storage_failure BEFORE INSERT ON project_risks
      BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END`);
    const input = f.batch([
      f.add(requirement),
      f.add({
        type: "risk",
        description: "验证回退",
        impact: "模拟后续写入失败",
        likelihood: "high",
        mitigation: null,
      }),
    ]);
    expect(
      (await f.ownerApi.projectMemory.previewAiReviewBatch(input)).valid
    ).toBe(true);
    const before = snapshot();
    await expect(
      f.ownerApi.projectMemory.commitAiReviewBatch(input)
    ).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });

  it("does not allow a project member or viewer to confirm a batch", async () => {
    const f = fixture();
    const input = f.batch([f.add(requirement)]);
    const before = snapshot();
    for (const api of [f.memberApi, f.viewerApi]) {
      await expect(
        api.projectMemory.commitAiReviewBatch(input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(snapshot()).toEqual(before);
  });

  it("fails preview when a task depends on an unselected phase", async () => {
    const f = fixture();
    f.add(phase);
    const input = f.batch([
      f.add({
        ...task,
        requirementCandidateKeys: [],
        dependsOnKeys: ["phase"],
      }),
    ]);
    await expect(
      f.ownerApi.projectMemory.previewAiReviewBatch(input)
    ).rejects.toThrow(/阶段|依赖/);
  });

  it("prevents task requirements from referring to a different project", async () => {
    const f = fixture();
    const other = db
      .insert(schema.projects)
      .values({
        code: "OTHER",
        name: "其他项目",
        customerGroupId: f.group.id,
        ownerUserId: f.owner.id,
      })
      .returning()
      .get();
    const foreignReq = db
      .insert(schema.requirements)
      .values({
        projectId: other.id,
        code: "REQ-001",
        title: "其他项目需求",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    const input = f.batch([
      f.add(phase),
      f.add({
        ...task,
        requirementCandidateKeys: [],
        dependsOnKeys: ["phase"],
        requirementIds: [foreignReq.id],
      }),
    ]);
    const before = snapshot();
    await expect(
      f.ownerApi.projectMemory.previewAiReviewBatch(input)
    ).rejects.toThrow(/需求|项目/);
    await expect(
      f.ownerApi.projectMemory.commitAiReviewBatch(input)
    ).rejects.toThrow(/需求|项目/);
    expect(snapshot()).toEqual(before);
  });

  it("keeps source quotations out of timeline summaries visible to non-members", async () => {
    const f = fixture();
    await f.ownerApi.projectMemory.commitAiReviewBatch(
      f.batch([f.add(requirement)])
    );
    const timeline = await f.viewerApi.projectMemory.timeline({
      projectId: f.project.id,
    });
    const progress = await f.viewerApi.projectMemory.progressTimeline({
      projectId: f.project.id,
    });
    expect(JSON.stringify(timeline)).not.toContain(evidenceQuote);
    expect(JSON.stringify(progress)).not.toContain(evidenceQuote);
  });

  it("filters legacy evidence summaries on read without rewriting the original events", async () => {
    const f = fixture();
    db.insert(schema.projectEvents)
      .values({
        projectId: f.project.id,
        eventType: "requirement",
        actionType: "requirement.ai_evidence_attached",
        title: "历史证据关联",
        summary: evidenceQuote,
        uniqueKey: "legacy-evidence",
        occurredAt: when,
        createdBy: f.owner.id,
      })
      .run();
    for (const result of [
      await f.viewerApi.projectMemory.timeline({ projectId: f.project.id }),
      await f.viewerApi.projectMemory.progressTimeline({
        projectId: f.project.id,
      }),
    ])
      expect(JSON.stringify(result)).not.toContain(evidenceQuote);
    expect(
      JSON.stringify(
        await f.ownerApi.projectMemory.timeline({ projectId: f.project.id })
      )
    ).toContain(evidenceQuote);
    expect(db.select().from(schema.projectEvents).get()?.summary).toBe(
      evidenceQuote
    );
  });

  it("attaches evidence to an existing risk without changing the formal risk or the legacy evidence table", async () => {
    const f = fixture();
    const risk = db
      .insert(schema.projectRisks)
      .values({
        projectId: f.project.id,
        code: "RISK-001",
        description: "原有风险描述",
        likelihood: "medium",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    const item = f.add({
      type: "risk",
      description: "AI补充风险说明",
      impact: null,
      likelihood: "medium",
      mitigation: null,
    });
    await f.ownerApi.projectMemory.acceptAiCandidate({
      ...item,
      existingEntityId: risk.id,
    });
    expect(db.select().from(schema.projectRisks).get()).toEqual(risk);
    expect(db.select().from(schema.evidenceLinks).all()).toHaveLength(0);
    const accepted = db.select().from(schema.projectAiCandidates).get()!;
    expect(accepted.acceptedEntityType).toBe("risk");
    expect(accepted.acceptedEntityId).toBe(risk.id);
    expect(accepted.sourceDocumentId).toBe(f.source.id);
    expect(
      (
        await f.ownerApi.projectMemory.aiCandidateEvidence({
          candidateId: item.candidateId,
        })
      ).evidenceQuote
    ).toBe(evidenceQuote);
  });

  it("keeps requirement ownership distinct from task assignment and updates plan, my tasks and progress", async () => {
    const f = fixture();
    const req = db
      .insert(schema.requirements)
      .values({
        projectId: f.project.id,
        code: "REQ-001",
        title: "手工需求",
        createdBy: f.member.id,
      })
      .returning()
      .get();
    const phaseRow = db
      .insert(schema.projectPlanItems)
      .values({
        projectId: f.project.id,
        code: "PHASE-001",
        itemType: "phase",
        title: "实施阶段",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    const input = {
      requirementId: req.id,
      expectedVersion: 0,
      expectedProjectVersion: 0,
      confirmationNote: "隔离验收",
      requirementOwnerUserId: f.owner.id,
      task: {
        title: "执行需求",
        phaseId: phaseRow.id,
        ownerUserId: f.member.id,
      },
    };
    await expect(
      f.memberApi.requirement.confirmAndCreateTask(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const result = await f.ownerApi.requirement.confirmAndCreateTask(input);
    const after = snapshot();
    await expect(
      f.ownerApi.requirement.confirmAndCreateTask(input)
    ).rejects.toThrow();
    expect(snapshot()).toEqual(after);
    expect(
      (await f.ownerApi.requirement.get({ requirementId: req.id })).ownerUserId
    ).toBe(f.owner.id);
    expect(
      (await f.memberApi.projectPlan.myTasks({ assignedByMe: false }))[0].id
    ).toBe(result.taskId);
    const project = db.select().from(schema.projects).get()!;
    await f.memberApi.projectPlan.changeTaskStatus({
      taskId: result.taskId,
      expectedVersion: 0,
      expectedProjectVersion: project.version,
      status: "done",
      actualOutcome: "隔离验收完成",
    });
    const plan = await f.ownerApi.projectPlan.list({ projectId: f.project.id });
    expect(plan.phases[0].progress).toBe(100);
    expect(plan.phases[0].tasks[0].status).toBe("done");
    expect(
      (await f.viewerApi.projectMemory.timeline({ projectId: f.project.id }))
        .items.length
    ).toBeGreaterThan(1);
  });

  it("supports manual completion of an AI delivery draft and blocks acceptance until its evidence is complete", async () => {
    const f = fixture();
    const draft = f.add({
      type: "delivery_draft",
      versionNo: "V0.1",
      name: "验证交付",
      scope: "字段验证",
      plannedReleaseDate: null,
      knownIssues: null,
      requirementCandidateKeys: ["req"],
      artifacts: [
        {
          artifactType: "document",
          name: "说明书",
          externalUrl: null,
          description: null,
        },
      ],
    });
    await f.ownerApi.projectMemory.commitAiReviewBatch(
      f.batch([draft, f.add(requirement)])
    );
    const version = db.select().from(schema.deliveryVersions).get()!;
    const currentVersion = () =>
      db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, f.project.id))
        .get()!.version;
    const change = async (status: "testing" | "released" | "accepted") => {
      const latest = db.select().from(schema.deliveryVersions).get()!;
      return f.ownerApi.delivery.changeStatus({
        deliveryVersionId: version.id,
        expectedVersion: latest.version,
        expectedProjectVersion: currentVersion(),
        status,
        acceptanceConclusion:
          status === "accepted" ? "隔离测试验收结论" : undefined,
      });
    };
    await change("testing");
    await change("released");
    await expect(change("accepted")).rejects.toThrow(/测试/);
    const record = await f.memberApi.delivery.addTestRecord({
      deliveryVersionId: version.id,
      expectedProjectVersion: currentVersion(),
      name: "字段测试",
      passedCount: 9,
      failedCount: 1,
    });
    await expect(change("accepted")).rejects.toThrow(/失败测试/);
    await f.memberApi.delivery.updateTestRecord({
      testRecordId: record.id,
      expectedVersion: record.version,
      expectedProjectVersion: currentVersion(),
      name: "字段测试复验",
      testType: "functional",
      passedCount: 10,
      failedCount: 0,
      conclusion: "全部通过",
    });
    await expect(change("accepted")).rejects.toThrow(/部署/);
    await f.ownerApi.delivery.addDeployment({
      deliveryVersionId: version.id,
      expectedProjectVersion: currentVersion(),
      environmentType: "test",
      environmentName: "隔离测试环境",
      deploymentUrl: "https://example.invalid/acceptance",
      deployedAt: when,
    });
    const latest = db.select().from(schema.deliveryVersions).get()!;
    await expect(
      f.memberApi.delivery.changeStatus({
        deliveryVersionId: version.id,
        expectedVersion: latest.version,
        expectedProjectVersion: currentVersion(),
        status: "accepted",
        acceptanceConclusion: "越权验收",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await change("accepted");
    const trace = await f.ownerApi.delivery.trace({
      projectId: f.project.id,
      deliveryVersionId: version.id,
    });
    expect(trace.versions[0].status).toBe("accepted");
    expect(trace.requirements).toHaveLength(1);
    expect(trace.tests[0].passedCount).toBe(10);
    expect(trace.deployments).toHaveLength(1);
  });
});
