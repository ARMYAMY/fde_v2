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
import { randomUUID } from "node:crypto";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import * as schema from "@db/schema";
import { ProjectAiCandidateSchema } from "@contracts/projectMemoryAi";

// Exercise real routers and transactions against a private in-memory database.
// The image-publication regression also uses the guarded CI file root.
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
import { createApp } from "../app";
import { env } from "../lib/env";
import { issueAccessToken } from "./authToken";
import { assertTestEnvironment } from "../../tests/support/environment";
import { getDb, getSqliteClient } from "../queries/connection";
import {
  candidateDedupeKey,
  handleCandidateExtractJob,
  handleSummaryJob,
  validateProjectReviewDependencies,
  PROJECT_SUMMARY_PROMPT_VERSION,
} from "./projectMemoryAi";
import * as llm from "../lib/llm";
import { processJobBatch } from "./workspaceWorker";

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
      "requirement_revisions",
      "decisions",
      "decision_options",
      "project_plan_items",
      "project_task_requirement_links",
      "project_progress_updates",
      "project_risks",
      "project_stakeholders",
      "delivery_versions",
      "delivery_artifacts",
      "delivery_requirement_links",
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

  it.each(["edited", "type-batch", "review-batch"] as const)(
    "preserves spreadsheet evidence through %s confirmation",
    async entry => {
      const f = fixture();
      const locator = { kind: "spreadsheet", sheet: "范围", range: "B2:B2", start: 0, end: evidenceQuote.length };
      const item = f.add({ ...requirement, evidenceLocator: locator });
      const api = f.ownerApi.projectMemory;
      if (entry === "edited") {
        const original = db.select().from(schema.projectAiCandidates).get()!;
        await api.acceptAiCandidate({ ...item, editedPayload: { ...original.payloadJson, title: "核对后的需求" } });
      } else if (entry === "type-batch") {
        await api.batchAcceptAiCandidates({ projectId: f.project.id, type: "requirement", targetMode: "confirm", items: [item] });
      } else {
        await api.commitAiReviewBatch(f.batch([item]));
      }
      expect(db.select().from(schema.requirements).all()).toMatchObject([{ title: entry === "edited" ? "核对后的需求" : requirement.title }]);
      expect(db.select().from(schema.projectAiCandidates).get()).toMatchObject({ status: "accepted", payloadJson: { evidenceLocator: locator } });
    }
  );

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

  describe("same-type bulk acceptance", () => {
    function twoRequirements(f: ReturnType<typeof fixture>) {
      const first = f.add({
        ...requirement,
        candidateKey: "req-a",
        title: "需求甲",
      });
      const second = f.add({
        ...requirement,
        candidateKey: "req-b",
        title: "需求乙",
      });
      return {
        projectId: f.project.id,
        type: "requirement" as const,
        targetMode: "confirm" as const,
        items: [second, first],
      };
    }

    it("writes facts, revisions and side effects in request order and queues only the final summary", async () => {
      const f = fixture();
      const input = twoRequirements(f);
      const result =
        await f.ownerApi.projectMemory.batchAcceptAiCandidates(input);
      const facts = db
        .select()
        .from(schema.requirements)
        .orderBy(schema.requirements.id)
        .all();
      expect(facts.map(row => row.title)).toEqual(["需求乙", "需求甲"]);
      expect(result).toEqual({
        results: facts.map((row, index) => ({
          entityType: "requirement",
          entityId: row.id,
          nextRevision: index + 1,
        })),
        nextRevision: 2,
      });
      expect(db.select().from(schema.projects).get()).toMatchObject({
        id: f.project.id,
        version: f.project.version + 2,
        memoryRevision: 2,
        summaryStatus: "stale",
      });

      const audit = db
        .select()
        .from(schema.auditLogs)
        .orderBy(schema.auditLogs.id)
        .all();
      const events = db
        .select()
        .from(schema.projectEvents)
        .orderBy(schema.projectEvents.id)
        .all();
      const outbox = db
        .select()
        .from(schema.domainOutbox)
        .orderBy(schema.domainOutbox.id)
        .all();
      expect(audit).toHaveLength(2);
      expect(events).toHaveLength(2);
      expect(outbox).toHaveLength(2);
      for (const [index, { candidateId }] of input.items.entries()) {
        const entityId = facts[index].id;
        const key = `project-ai-candidate:${candidateId}:accepted`;
        expect(
          db
            .select()
            .from(schema.projectAiCandidates)
            .where(eq(schema.projectAiCandidates.id, candidateId))
            .get()
        ).toMatchObject({
          status: "accepted",
          acceptedEntityId: entityId,
          version: 1,
          reviewedBy: f.owner.id,
        });
        expect(audit[index]).toMatchObject({
          actorUserId: f.owner.id,
          entityId,
          action: "requirement.ai_candidate_accepted",
          beforeJson: { candidateId },
          source: "ai_accept",
        });
        expect(events[index]).toMatchObject({
          targetId: entityId,
          uniqueKey: key,
        });
        expect(outbox[index]).toMatchObject({
          aggregateId: entityId,
          aggregateVersion: index + 1,
          uniqueKey: `memory:${key}`,
          payloadJson: {
            projectId: f.project.id,
            entityId,
            memoryRevision: index + 1,
          },
        });
      }
      expect(db.select().from(schema.backgroundJobs).all()).toMatchObject([
        {
          jobType: "project_summary_generate",
          businessKey: `project-summary:${f.project.id}:2:${PROJECT_SUMMARY_PROMPT_VERSION}`,
          payloadJson: { projectId: f.project.id, memoryRevision: 2 },
        },
      ]);
    });

    it("rolls back the first accepted item if storage rejects the second, then retries the same batch", async () => {
      const f = fixture();
      const input = twoRequirements(f);
      const before = snapshot();
      sqlite.exec(`CREATE TEMP TRIGGER fail_second_bulk_requirement BEFORE INSERT ON requirements
        WHEN NEW.title = '需求甲' AND EXISTS (
          SELECT 1 FROM project_ai_candidates WHERE candidate_key = 'req-b' AND status = 'accepted'
        )
        BEGIN SELECT RAISE(ABORT, 'second bulk requirement failed'); END`);
      try {
        await expect(
          f.ownerApi.projectMemory.batchAcceptAiCandidates(input)
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(snapshot()).toEqual(before);
      } finally {
        sqlite.exec("DROP TRIGGER fail_second_bulk_requirement");
      }
      const retry =
        await f.ownerApi.projectMemory.batchAcceptAiCandidates(input);
      expect(retry.nextRevision).toBe(2);
      expect(db.select().from(schema.requirements).all()).toHaveLength(2);
      expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
    });

    it("refuses non-managers and candidates outside the requested project without business writes", async () => {
      const f = fixture();
      const input = twoRequirements(f);
      const other = db
        .insert(schema.projects)
        .values({
          code: "BULK-OTHER",
          name: "另一个隔离项目",
          customerGroupId: f.group.id,
          ownerUserId: f.owner.id,
        })
        .returning()
        .get();
      const before = snapshot();
      for (const api of [f.memberApi, f.viewerApi]) {
        await expect(
          api.projectMemory.batchAcceptAiCandidates(input)
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(snapshot()).toEqual(before);
      }
      await expect(
        f.ownerApi.projectMemory.batchAcceptAiCandidates({
          ...input,
          projectId: other.id,
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(snapshot()).toEqual(before);
    });

    it("rejects a partially overlapping batch and preserves both the accepted and pending candidates", async () => {
      const f = fixture();
      const input = twoRequirements(f);
      const third = f.add({
        ...requirement,
        candidateKey: "req-c",
        title: "需求丙",
      });
      await f.ownerApi.projectMemory.batchAcceptAiCandidates(input);
      const afterFirst = snapshot();
      await expect(
        f.ownerApi.projectMemory.batchAcceptAiCandidates({
          ...input,
          items: [input.items[0], third],
        })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: "部分候选已被其他人处理，请刷新后重试",
      });
      expect(snapshot()).toEqual(afterFirst);
      expect(
        db
          .select()
          .from(schema.projectAiCandidates)
          .where(eq(schema.projectAiCandidates.id, third.candidateId))
          .get()
      ).toMatchObject({
        status: "pending",
        acceptedEntityId: null,
        version: 0,
      });
    });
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

  it.each([
    { mode: undefined, formal: "proposed", recorded: "confirm" },
    { mode: "draft", formal: "proposed", recorded: "draft" },
    { mode: "confirm", formal: "confirmed", recorded: "confirm" },
  ] as const)(
    "records single requirement mode $mode as $recorded and creates a $formal requirement",
    async ({ mode, formal, recorded }) => {
      const f = fixture();
      const { candidateId, expectedVersion } = f.add(requirement);
      const result = await f.ownerApi.projectMemory.acceptAiCandidate({
        candidateId,
        expectedVersion,
        ...(mode === undefined ? {} : { targetMode: mode }),
      });
      expect(db.select().from(schema.requirements).get()).toMatchObject({
        id: result.entityId,
        status: formal,
        confirmedBy: formal === "confirmed" ? f.owner.id : null,
        confirmedAt: formal === "confirmed" ? expect.any(Date) : null,
      });
      expect(db.select().from(schema.projectAiCandidates).get()).toMatchObject({
        id: candidateId,
        status: "accepted",
        version: 1,
        targetMode: recorded,
        acceptedEntityType: "requirement",
        acceptedEntityId: result.entityId,
      });
    }
  );

  it("updates the same requirement and records the exact before and after fields in its revision", async () => {
    const f = fixture();
    const accept = f.ownerApi.projectMemory.acceptAiCandidate;
    const original = await accept({
      ...f.add(requirement),
      targetMode: "draft",
    });
    const oldFields = {
      title: requirement.title,
      customerStatement: requirement.customerStatement,
      businessValue: requirement.businessValue,
      priority: requirement.priority,
    };
    const newFields = {
      title: "复核后的需求",
      customerStatement: null,
      businessValue: "减少返工",
      priority: "low",
    };
    const update = f.add({
      ...requirement,
      ...newFields,
      operation: "update",
      targetEntityId: original.entityId,
    });
    const result = await accept(update);
    expect(result).toEqual({
      entityType: "requirement",
      entityId: original.entityId,
      nextRevision: 2,
    });
    expect(db.select().from(schema.requirements).all()).toMatchObject([
      {
        ...newFields,
        id: original.entityId,
        status: "proposed",
        confirmedBy: null,
        version: 1,
      },
    ]);
    const revisions = db.select().from(schema.requirementRevisions).all();
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({
      requirementId: original.entityId,
      revision: 1,
      changedBy: f.owner.id,
    });
    expect(revisions[0].beforeJson).toEqual(oldFields);
    expect(revisions[0].afterJson).toEqual(newFields);
    expect(db.select().from(schema.evidenceLinks).all()).toHaveLength(1);
  });

  it.each([undefined, "draft", "confirm"] as const)(
    "replaces proposed decision options but protects confirmed ones (%s)",
    async mode => {
      const f = fixture();
      const accept = f.ownerApi.projectMemory.acceptAiCandidate;
      const decision = {
        type: "decision",
        title: "方案选择",
        problem: null,
        finalChoice: null,
        rationale: null,
        options: [
          {
            title: "原方案",
            pros: "已验证",
            cons: null,
            rejectionReason: null,
          },
        ],
      };
      const { candidateId, expectedVersion } = f.add(decision);
      const original = await accept({
        candidateId,
        expectedVersion,
        ...(mode === undefined ? {} : { targetMode: mode }),
      });
      expect(db.select().from(schema.decisions).get()).toMatchObject({
        id: original.entityId,
        status: mode === "confirm" ? "confirmed" : "proposed",
      });
      expect(db.select().from(schema.projectAiCandidates).get()).toMatchObject({
        id: candidateId,
        targetMode: mode ?? "confirm",
      });
      const options = [
        { title: "方案乙", pros: "较快", cons: null, rejectionReason: null },
        { title: "方案甲", pros: null, cons: "较慢", rejectionReason: "延期" },
      ];
      const update = f.add({
        ...decision,
        operation: "update",
        targetEntityId: original.entityId,
        title: "复核后的选择",
        finalChoice: "方案乙",
        options,
      });
      const readOptions = () =>
        db
          .select()
          .from(schema.decisionOptions)
          .where(eq(schema.decisionOptions.decisionId, original.entityId))
          .orderBy(schema.decisionOptions.id)
          .all();
      if (mode === "confirm") {
        const before = snapshot();
        const beforeOptions = readOptions();
        await expect(accept(update)).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: expect.stringContaining("已确认决策"),
        });
        expect(snapshot()).toEqual(before);
        expect(readOptions()).toEqual(beforeOptions);
        return;
      }
      expect(await accept(update)).toEqual({
        entityType: "decision",
        entityId: original.entityId,
        nextRevision: 2,
      });
      expect(db.select().from(schema.decisions).all()).toMatchObject([
        {
          id: original.entityId,
          title: "复核后的选择",
          finalChoice: "方案乙",
          status: "proposed",
          version: 1,
        },
      ]);
      expect(readOptions()).toMatchObject(options);
      expect(db.select().from(schema.evidenceLinks).all()).toHaveLength(1);
    }
  );

  it("updates a phase and its task in place and preserves the existing assignment on a complete suggestion", async () => {
    const f = fixture();
    const accept = f.ownerApi.projectMemory.acceptAiCandidate;
    const parent = await accept(f.add(phase));
    const ownerRequirement = await accept(f.add(requirement));
    const singleTask = { ...task, requirementCandidateKeys: [], dependsOnKeys: [], requirementIds: [ownerRequirement.entityId] };
    const created = await accept({
      ...f.add(singleTask),
      phaseId: parent.entityId,
      ownerUserId: f.member.id,
    });
    const planItem = (id: number) =>
      db
        .select()
        .from(schema.projectPlanItems)
        .where(eq(schema.projectPlanItems.id, id))
        .get()!;
    const originalTask = planItem(created.entityId);
    expect(originalTask).toMatchObject({
      ownerUserId: f.member.id,
      assignedBy: f.owner.id,
      assignedAt: expect.any(Date),
    });
    await accept(
      f.add({
        ...phase,
        operation: "update",
        targetEntityId: parent.entityId,
        title: "第二阶段",
        plannedStartDate: "2026-03-01",
        plannedEndDate: "2026-03-01",
      })
    );
    await accept({
      ...f.add({
        ...singleTask,
        requirementIds: [],
        operation: "complete",
        targetEntityId: created.entityId,
        title: "已复核",
      }),
      ownerUserId: null,
    });
    expect(planItem(parent.entityId)).toMatchObject({
      itemType: "phase",
      title: "第二阶段",
      plannedEndDate: "2026-03-01",
      version: 1,
    });
    expect(planItem(created.entityId)).toMatchObject({
      itemType: "task",
      parentId: parent.entityId,
      title: "已复核",
      status: originalTask.status,
      version: 1,
      ownerUserId: f.member.id,
      assignedBy: f.owner.id,
      assignedAt: originalTask.assignedAt,
    });
    expect(
      db.select().from(schema.projectTaskRequirementLinks).all()
    ).toMatchObject([{ taskId: created.entityId, requirementId: ownerRequirement.entityId }]);
  });

  it("updates risk and stakeholder records in place and only appends progress", async () => {
    const f = fixture();
    const accept = f.ownerApi.projectMemory.acceptAiCandidate;
    const risk = {
      type: "risk",
      description: "延期",
      impact: "里程碑",
      likelihood: "medium",
      mitigation: null,
    };
    const stakeholder = {
      type: "stakeholder",
      name: "测试甲",
      title: null,
      projectRole: null,
      concerns: null,
      influence: "low",
      attitude: "neutral",
    };
    const progress = {
      type: "progress_update",
      title: "首轮进展",
      completedItems: "已复核",
      inProgressItems: null,
      blockers: null,
      nextSteps: null,
      occurredAt: when.toISOString(),
    };
    const riskRow = await accept({ ...f.add(risk), ownerUserId: f.member.id });
    const person = await accept(f.add(stakeholder));
    const firstUpdate = await accept(f.add(progress));
    await accept({
      ...f.add({
        ...risk,
        operation: "update",
        targetEntityId: riskRow.entityId,
        mitigation: "补排期",
      }),
      ownerUserId: null,
    });
    await accept(
      f.add({
        ...stakeholder,
        operation: "update",
        targetEntityId: person.entityId,
        attitude: "supportive",
      })
    );
    const secondUpdate = await accept(
      f.add({
        ...progress,
        title: "后续进展",
        operation: "update",
        targetEntityId: firstUpdate.entityId,
      })
    );
    expect(db.select().from(schema.projectRisks).all()).toMatchObject([
      {
        id: riskRow.entityId,
        mitigation: "补排期",
        ownerUserId: f.member.id,
        sourceDocumentId: f.source.id,
        version: 1,
      },
    ]);
    expect(db.select().from(schema.projectStakeholders).all()).toMatchObject([
      {
        id: person.entityId,
        attitude: "supportive",
        sourceDocumentId: f.source.id,
        version: 1,
      },
    ]);
    expect(secondUpdate.entityId).not.toBe(firstUpdate.entityId);
    expect(
      db
        .select()
        .from(schema.projectProgressUpdates)
        .orderBy(schema.projectProgressUpdates.id)
        .all()
    ).toMatchObject([
      {
        id: firstUpdate.entityId,
        title: progress.title,
        origin: "ai_confirmed",
        occurredAt: when,
      },
      {
        id: secondUpdate.entityId,
        title: "后续进展",
        origin: "ai_confirmed",
        occurredAt: when,
      },
    ]);
  });

  it("refuses an update suggestion for an existing delivery draft and preserves its artifacts", async () => {
    const f = fixture();
    const accept = f.ownerApi.projectMemory.acceptAiCandidate;
    const draft = {
      type: "delivery_draft",
      versionNo: "V0.1",
      name: "交付说明",
      scope: "复核",
      plannedReleaseDate: null,
      knownIssues: null,
      artifacts: [
        {
          artifactType: "document",
          name: "初稿",
          externalUrl: null,
          description: null,
        },
      ],
    };
    const original = await accept(f.add(draft));
    const update = f.add({
      ...draft,
      operation: "update",
      targetEntityId: original.entityId,
      artifacts: [],
    });
    const before = snapshot();
    const artifacts = db.select().from(schema.deliveryArtifacts).all();
    expect(artifacts).toMatchObject([
      { deliveryVersionId: original.entityId, name: "初稿" },
    ]);
    await expect(accept(update)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("AI交付草稿"),
    });
    expect(snapshot()).toEqual(before);
    expect(db.select().from(schema.deliveryArtifacts).all()).toEqual(artifacts);
  });

  it("writes five numbered phases and keeps all eighteen task parents", async () => {
    const f = fixture();
    const phaseItems = Array.from({ length: 5 }, (_, index) =>
      f.add({
        ...phase,
        title: `阶段${index + 1}`,
        candidateKey: `phase-${index + 1}`,
      })
    );
    const taskItems: Array<ReturnType<typeof f.add>> = [];
    const subtaskCounts = [3, 4, 3, 4, 4];
    let taskIndex = 0;
    for (const [phaseIndex, count] of subtaskCounts.entries())
      for (let item = 0; item < count; item += 1) {
        taskIndex += 1;
        taskItems.push(
          f.add({
            ...task,
            title: `子任务${taskIndex}`,
            candidateKey: `task-${taskIndex}`,
            phaseCandidateKey: `phase-${phaseIndex + 1}`,
            requirementCandidateKeys: ["req"],
            dependsOnKeys: [`phase-${phaseIndex + 1}`],
          })
        );
      }
    const accepted = await f.ownerApi.projectMemory.commitAiReviewBatch(
      f.batch([f.add(requirement), ...phaseItems, ...taskItems])
    );
    expect(accepted.results).toHaveLength(24);
    const byCandidate = new Map(
      accepted.results.map(result => [result.candidateId, result])
    );
    const parentByTask = new Map<number, number>();
    for (const phaseItem of phaseItems) {
      const result = byCandidate.get(phaseItem.candidateId)!;
      expect(result.entityType).toBe("project_phase");
    }
    let cursor = 0;
    for (const [phaseIndex, count] of subtaskCounts.entries())
      for (let item = 0; item < count; item += 1) {
        const taskItem = taskItems[cursor];
        cursor += 1;
        const result = byCandidate.get(taskItem.candidateId)!;
        const row = db
          .select()
          .from(schema.projectPlanItems)
          .where(eq(schema.projectPlanItems.id, result.entityId))
          .get()!;
        expect(row.itemType).toBe("task");
        expect(row.parentId).toBe(
          byCandidate.get(phaseItems[phaseIndex].candidateId)!.entityId
        );
        parentByTask.set(result.entityId, row.parentId!);
      }
    expect(parentByTask.size).toBe(18);
    const plan = await f.ownerApi.projectPlan.list({ projectId: f.project.id });
    expect(plan.phases).toHaveLength(5);
    expect(
      plan.phases.reduce((total, phase) => total + phase.tasks.length, 0)
    ).toBe(18);
  });

  it("rejects action items without a phase or with an unknown phase key", async () => {
    const f = fixture();
    const baseTask = {
      type: "action_item" as const,
      version: 1 as const,
      sourceDocumentId: f.source.id,
      evidenceQuote,
      evidenceLocator: {
        kind: "text" as const,
        start: 0,
        end: evidenceQuote.length,
      },
      title: "缺少阶段的任务",
      description: null,
      suggestedOwnerName: null,
      dueDate: null,
      priority: "high" as const,
    };
    expect(() =>
      db.transaction(tx =>
        validateProjectReviewDependencies(tx, f.project.id, [
          { payload: ProjectAiCandidateSchema.parse(baseTask) },
        ])
      )
    ).toThrow(/阶段/);
    expect(() =>
      db.transaction(tx =>
        validateProjectReviewDependencies(tx, f.project.id, [
          {
            payload: ProjectAiCandidateSchema.parse({
              ...baseTask,
              phaseCandidateKey: "phase-missing",
              dependsOnKeys: ["phase-missing"],
            }),
          },
        ])
      )
    ).toThrow(/依赖建议/);
  });

  it("rechecks the linked requirement's project at commit after a successful preview", async () => {
    const f = fixture();
    const other = db
      .insert(schema.projects)
      .values({
        code: "TEST-TRANSFER",
        name: "另一个合成项目",
        customerGroupId: f.group.id,
        ownerUserId: f.owner.id,
      })
      .returning()
      .get();
    const linked = db
      .insert(schema.requirements)
      .values({
        projectId: f.project.id,
        code: "REQ-001",
        title: "任务关联的已有需求",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    const input = f.batch([
      f.add(phase),
      f.add({
        ...task,
        requirementIds: [linked.id],
        requirementCandidateKeys: [],
        dependsOnKeys: ["phase"],
      }),
    ]);
    const api = f.ownerApi.projectMemory;
    await expect(api.previewAiReviewBatch(input)).resolves.toMatchObject({
      valid: true,
      selectedCount: 2,
      memoryRevision: f.project.memoryRevision,
    });

    // Change only the dependency so the project's revision still passes the batch guard.
    db.update(schema.requirements)
      .set({ projectId: other.id })
      .where(eq(schema.requirements.id, linked.id))
      .run();
    const beforeCommit = snapshot();
    await expect(api.commitAiReviewBatch(input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("关联需求"),
    });
    expect(snapshot()).toEqual(beforeCommit);
  });

  it("rejects stale batches after a project update but lets the owner review the candidate individually", async () => {
    const f = fixture();
    const item = f.add(requirement);
    const mixed = f.batch([item, f.add(phase)]);
    const api = f.ownerApi.projectMemory;
    await expect(api.previewAiReviewBatch(mixed)).resolves.toMatchObject({
      valid: true,
      memoryRevision: f.project.memoryRevision,
    });

    const name = "人工更新后的项目";
    await f.ownerApi.project.update({
      projectId: f.project.id,
      expectedVersion: f.project.version,
      name,
    });
    const readProject = () =>
      db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, f.project.id))
        .get();
    expect(readProject()).toMatchObject({
      name,
      version: f.project.version + 1,
      memoryRevision: f.project.memoryRevision + 1,
    });
    const afterUpdate = snapshot();
    await expect(api.commitAiReviewBatch(mixed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(snapshot()).toEqual(afterUpdate);
    await expect(
      api.batchAcceptAiCandidates({
        projectId: f.project.id,
        type: "requirement",
        items: [item],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(afterUpdate);

    await expect(api.acceptAiCandidate(item)).resolves.toMatchObject({
      entityType: "requirement",
      nextRevision: f.project.memoryRevision + 2,
    });
    expect(db.select().from(schema.requirements).all()).toMatchObject([
      { projectId: f.project.id, title: requirement.title },
    ]);
    expect(readProject()).toMatchObject({
      name,
      version: f.project.version + 2,
      memoryRevision: f.project.memoryRevision + 2,
    });
  });

  it("rejects stale AI batches after a member publishes an image and preserves the image through individual review", async () => {
    const { fileRoot } = assertTestEnvironment(process.env, process.cwd());
    expect(env.projectFileRoot).toBe(fileRoot);
    const f = fixture();
    const projectId = f.project.id;
    const item = f.add(requirement);
    const mixed = f.batch([item, f.add(phase)]);
    const review = f.ownerApi.projectMemory;
    const readProject = () =>
      db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, projectId))
        .get();
    expect(await review.previewAiReviewBatch(mixed)).toMatchObject({
      valid: true,
      memoryRevision: f.project.memoryRevision,
    });

    const app = createApp();
    const token = await issueAccessToken(f.member.id, f.member.tokenVersion);
    const headers = { Authorization: `Bearer ${token}` };
    const draftId = randomUUID();
    const key = randomUUID();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
      "base64"
    );
    const form = new FormData();
    form.set("draftId", draftId);
    form.set("key", key);
    form.set(
      "file",
      new File([new Uint8Array(png)], "diagram.png", { type: "image/png" })
    );
    const route = `/api/project-architecture/${projectId}`;
    const uploaded = await app.request(`${route}/uploads`, {
      method: "POST",
      headers,
      body: form,
    });
    expect(uploaded.status).toBe(200);
    expect(readProject()).toMatchObject({
      version: f.project.version,
      memoryRevision: f.project.memoryRevision,
    });
    const published = await f.memberApi.project.saveArchitecture({
      projectId,
      draftId,
      operationId: randomUUID(),
      expectedVersion: 0,
      system: [key],
      business: [],
    });
    expect(published).toMatchObject({ version: 1, system: [{ id: key }] });
    expect(readProject()).toMatchObject({
      version: f.project.version + 1,
      memoryRevision: f.project.memoryRevision + 1,
    });

    const afterPublication = snapshot();
    await expect(review.commitAiReviewBatch(mixed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(snapshot()).toEqual(afterPublication);
    await expect(
      review.batchAcceptAiCandidates({
        projectId,
        type: "requirement",
        items: [item],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(afterPublication);

    const accepted = await review.acceptAiCandidate(item);
    expect(accepted).toMatchObject({
      entityType: "requirement",
      nextRevision: f.project.memoryRevision + 2,
    });
    expect(db.select().from(schema.requirements).all()).toMatchObject([
      { id: accepted.entityId, projectId, title: requirement.title },
    ]);
    expect(readProject()).toMatchObject({
      version: f.project.version + 2,
      memoryRevision: f.project.memoryRevision + 2,
    });
    expect(
      await f.ownerApi.project.getArchitecture({ projectId })
    ).toMatchObject({
      version: 1,
      system: [{ id: key }],
      business: [],
    });
    const original = await app.request(`${route}/images/${key}`, { headers });
    expect(original.status).toBe(200);
    expect(Buffer.from(await original.arrayBuffer())).toEqual(png);
  });

  it("preserves a member's saved tech stack when stale AI batches are rejected and an individual candidate is accepted", async () => {
    const f = fixture();
    const projectId = f.project.id;
    const item = f.add(requirement);
    const mixed = f.batch([item, f.add(phase)]);
    const review = f.ownerApi.projectMemory;
    const readProject = () =>
      db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, projectId))
        .get();
    const readStack = () => f.ownerApi.project.getTechStack({ projectId });

    expect(await review.previewAiReviewBatch(mixed)).toMatchObject({
      valid: true,
      memoryRevision: f.project.memoryRevision,
    });
    expect(await readStack()).toEqual({ version: 0, rows: [] });
    const rows = [
      {
        id: randomUUID(),
        item: "Database",
        selection: "SQLite",
        version: "3",
        purpose: "Fixture",
      },
    ];
    const savedStack = { version: 1, rows };
    expect(
      await f.memberApi.project.saveTechStack({
        projectId,
        expectedVersion: 0,
        operationId: randomUUID(),
        rows,
      })
    ).toEqual(savedStack);
    expect(await readStack()).toEqual(savedStack);
    expect(readProject()).toMatchObject({
      version: f.project.version + 1,
      memoryRevision: f.project.memoryRevision + 1,
    });

    const afterSave = snapshot();
    await expect(review.commitAiReviewBatch(mixed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(snapshot()).toEqual(afterSave);
    expect(await readStack()).toEqual(savedStack);
    await expect(
      review.batchAcceptAiCandidates({
        projectId,
        type: "requirement",
        items: [item],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(afterSave);
    expect(await readStack()).toEqual(savedStack);

    const accepted = await review.acceptAiCandidate(item);
    expect(accepted).toMatchObject({
      entityType: "requirement",
      nextRevision: f.project.memoryRevision + 2,
    });
    expect(db.select().from(schema.requirements).all()).toMatchObject([
      { id: accepted.entityId, projectId, title: requirement.title },
    ]);
    expect(readProject()).toMatchObject({
      version: f.project.version + 2,
      memoryRevision: f.project.memoryRevision + 2,
    });
    expect(await readStack()).toEqual(savedStack);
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

  it("accepts a valid revised quotation and locator on an individually edited candidate", async () => {
    const f = fixture();
    const item = f.add(requirement);
    const revisedQuote = "缺失字段保持为空";
    const start = evidenceQuote.indexOf(revisedQuote);
    const revisedLocator = {
      kind: "text",
      start,
      end: start + revisedQuote.length,
    };
    await f.ownerApi.projectMemory.acceptAiCandidate({
      ...item,
      editedPayload: {
        ...requirement,
        version: 1,
        sourceDocumentId: f.source.id,
        evidenceQuote: revisedQuote,
        evidenceLocator: revisedLocator,
      },
    });
    expect(db.select().from(schema.projectAiCandidates).get()).toMatchObject({
      id: item.candidateId,
      status: "accepted",
      evidenceQuote: revisedQuote,
      evidenceLocatorJson: revisedLocator,
      payloadJson: {
        evidenceQuote: revisedQuote,
        evidenceLocator: revisedLocator,
      },
    });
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
          evidenceLocator: { kind: "text", start: 999, end: 1000 },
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
    const originalLocator = { kind: "text", start: 0, end: evidenceQuote.length };
    expect(accepted.evidenceLocatorJson).toEqual(originalLocator);
    expect(accepted.payloadJson).toMatchObject({
      sourceDocumentId: f.source.id, evidenceQuote, evidenceLocator: originalLocator,
    });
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

  it("restores updated requirements, options, artifacts and links after a final summary failure", async () => {
    const f = fixture();
    const original = db
      .insert(schema.requirements)
      .values({
        projectId: f.project.id,
        code: "REQ-001",
        title: "Original title",
        createdBy: f.owner.id,
      })
      .returning()
      .get();
    const updated = f.add({
      ...requirement,
      candidateKey: "updated",
      operation: "update",
      targetEntityId: original.id,
    });
    const created = f.add({ ...requirement, title: "New requirement" });
    const choice = f.add({
      type: "decision",
      title: "Choose a format",
      problem: null,
      finalChoice: null,
      rationale: null,
      options: [
        { title: "PDF", pros: null, cons: null, rejectionReason: null },
      ],
    });
    const stage = f.add(phase);
    const action = f.add(task);
    const delivery = f.add({
      type: "delivery_draft",
      versionNo: "V1",
      name: "Review",
      scope: "Synthetic",
      plannedReleaseDate: null,
      knownIssues: null,
      requirementCandidateKeys: ["updated", "req"],
      artifacts: [
        {
          artifactType: "document",
          name: "Report",
          externalUrl: null,
          description: null,
        },
      ],
    });
    // Create the update first but submit it after the new requirement.
    const input = f.batch([delivery, action, choice, created, stage, updated]);
    expect(
      (await f.ownerApi.projectMemory.previewAiReviewBatch(input)).valid
    ).toBe(true);
    const before = snapshot();
    // Enqueueing early must not trigger the fault: the success would fail the
    // rejects assertion below. Check the candidate and dependent writes first.
    sqlite.exec(`CREATE TRIGGER fail_review_summary BEFORE INSERT ON background_jobs
      WHEN NEW.job_type = 'project_summary_generate'
        AND (SELECT COUNT(*) FROM project_ai_candidates
             WHERE project_id = json_extract(NEW.payload_json, '$.projectId') AND status = 'accepted') = 6
        AND (SELECT COUNT(*) FROM delivery_requirement_links
             WHERE project_id = json_extract(NEW.payload_json, '$.projectId')) = 2
        AND EXISTS (SELECT 1 FROM requirement_revisions)
        AND EXISTS (SELECT 1 FROM decision_options)
        AND EXISTS (SELECT 1 FROM project_task_requirement_links)
        AND EXISTS (SELECT 1 FROM delivery_artifacts)
      BEGIN SELECT RAISE(ABORT, 'synthetic final summary failure'); END`);
    await expect(
      f.ownerApi.projectMemory.commitAiReviewBatch(input)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(snapshot()).toEqual(before);

    sqlite.exec("DROP TRIGGER fail_review_summary");
    const { results, nextRevision } =
      await f.ownerApi.projectMemory.commitAiReviewBatch(input);
    expect(results.map(row => row.candidateId)).toEqual(
      [created, updated, choice, stage, action, delivery].map(
        item => item.candidateId
      )
    );
    expect(nextRevision).toBe(f.project.memoryRevision + results.length);
    expect(results[1].entityId).toBe(original.id);
    expect(db.select().from(schema.requirementRevisions).all()).toMatchObject([
      { requirementId: original.id, beforeJson: { title: original.title } },
    ]);
    expect(db.select().from(schema.decisionOptions).all()).toMatchObject([
      { decisionId: results[2].entityId, title: "PDF" },
    ]);
    expect(
      db.select().from(schema.projectTaskRequirementLinks).all()
    ).toMatchObject([
      { taskId: results[4].entityId, requirementId: results[0].entityId },
    ]);
    expect(db.select().from(schema.deliveryArtifacts).all()).toMatchObject([
      { deliveryVersionId: results[5].entityId, name: "Report" },
    ]);
    const links = db.select().from(schema.deliveryRequirementLinks).all();
    expect(links).toHaveLength(2);
    expect(
      links.every(row => row.deliveryVersionId === results[5].entityId)
    ).toBe(true);
    expect(new Set(links.map(row => row.requirementId))).toEqual(
      new Set([original.id, results[0].entityId])
    );
    expect(db.select().from(schema.backgroundJobs).all()).toMatchObject([
      {
        payloadJson: { projectId: f.project.id, memoryRevision: nextRevision },
      },
    ]);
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
    ).resolves.toEqual(result);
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

describe("automatic project summaries using real JSON validation and isolated SQLite", () => {
  const summary = {
    objective: "形成可验收的验证结果",
    currentProgress: ["正在准备验证"],
    confirmedRequirements: ["已确认：缺失字段留空"],
    confirmedDecisions: ["采用统一解析"],
    currentTasks: ["待分配：验证附件"],
    risksAndBlockers: [],
    stakeholders: [],
    nextActions: ["验证附件"],
  };
  const response = (value: unknown) =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                typeof value === "string" ? value : JSON.stringify(value),
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  const row = (projectId: number, revision: number) =>
    db
      .select()
      .from(schema.projectSummaries)
      .where(eq(schema.projectSummaries.projectId, projectId))
      .all()
      .find(s => s.memoryRevision === revision);
  const readProject = (id: number) =>
    db.select().from(schema.projects).where(eq(schema.projects.id, id)).get()!;
  const setRevision = (id: number, revision: number) =>
    db
      .update(schema.projects)
      .set({ memoryRevision: revision, summaryStatus: "stale" })
      .where(eq(schema.projects.id, id))
      .run();
  const addSummary = (projectId: number, revision: number, status = "done") =>
    db
      .insert(schema.projectSummaries)
      .values({
        projectId,
        memoryRevision: revision,
        status,
        model: "old-test-model",
        promptVersion: "project-memory-summary-v1",
        summaryJson:
          status === "done" ? { ...summary, objective: "历史摘要" } : null,
      })
      .returning()
      .get();

  beforeEach(() => {
    // Every fetch is replaced below; no real provider or production API is used.
    vi.stubEnv("LLM_MOCK", "0");
    vi.stubEnv("LLM_API_KEY", "isolated-summary-test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("Unexpected network call in summary test");
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends all eight fields and only formal facts, then saves evidence without changing business data", async () => {
    const f = fixture();
    db.update(schema.projects)
      .set({ objective: "验证缺失字段", currentSituation: "准备验证" })
      .where(eq(schema.projects.id, f.project.id))
      .run();
    for (const status of [
      "proposed",
      "confirmed",
      "in_progress",
      "delivered",
      "rejected",
    ])
      db.insert(schema.requirements)
        .values({
          projectId: f.project.id,
          code: `REQ-${status}`,
          title: `requirement-${status}`,
          status,
          createdBy: f.owner.id,
        })
        .run();
    for (const status of ["proposed", "confirmed", "cancelled", "superseded"])
      db.insert(schema.decisions)
        .values({
          projectId: f.project.id,
          code: `DEC-${status}`,
          title: `decision-${status}`,
          status,
          createdBy: f.owner.id,
        })
        .run();
    db.insert(schema.projectPlanItems)
      .values({
        projectId: f.project.id,
        itemType: "task",
        code: "TASK-summary",
        title: "验证附件",
        createdBy: f.owner.id,
      })
      .run();
    f.add({ ...requirement, title: "pending-candidate-must-not-be-a-fact" });
    const businessBefore = snapshot();
    const fetchMock = vi.fn().mockResolvedValue(response(summary));
    vi.stubGlobal("fetch", fetchMock);
    await handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 },
      async () => true
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    for (const key of Object.keys(summary))
      expect(body.messages[0].content).toContain(key);
    const facts = JSON.parse(body.messages[1].content).formalProjectFacts;
    expect(
      facts.requirements.map((r: { status: string }) => r.status).sort()
    ).toEqual(["confirmed", "delivered", "in_progress"]);
    expect(facts.decisions.map((d: { status: string }) => d.status)).toEqual([
      "confirmed",
    ]);
    expect(body.messages[1].content).not.toContain(
      "pending-candidate-must-not-be-a-fact"
    );
    expect(body.messages[1].content).not.toContain(evidenceQuote);
    const saved = row(f.project.id, 0)!;
    expect(saved.summaryJson).toEqual(summary);
    expect(saved.status).toBe("done");
    expect(saved.promptVersion).toBe(PROJECT_SUMMARY_PROMPT_VERSION);
    expect(
      saved.evidenceJson?.filter(e => e.type === "requirement")
    ).toHaveLength(3);
    expect(saved.evidenceJson?.filter(e => e.type === "decision")).toHaveLength(
      1
    );
    expect(readProject(f.project.id)).toMatchObject({
      memoryRevision: 0,
      version: 0,
      summaryStatus: "current",
      summaryGeneratedFromRevision: 0,
    });
    const after = snapshot();
    for (const table of [
      "requirements",
      "decisions",
      "project_plan_items",
      "project_ai_candidates",
      "audit_logs",
      "project_events",
    ])
      expect(after[table]).toEqual(businessBefore[table]);
    expect(
      db
        .select()
        .from(schema.backgroundJobs)
        .all()
        .filter(j => j.jobType === "project_search_index")
    ).toHaveLength(1);
    expect(
      await f.ownerApi.projectMemory.getSummary({ projectId: f.project.id })
    ).toMatchObject({ stale: false, item: { status: "done" } });
  });

  it("feeds missing-field errors back to the model and saves only the corrected result", async () => {
    const f = fixture();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ objective: "缺少七个字段" }))
      .mockResolvedValueOnce(
        response(`\`\`\`json\n${JSON.stringify(summary)}\n\`\`\``)
      );
    vi.stubGlobal("fetch", fetchMock);
    await handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 },
      async () => true
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retry = JSON.parse(fetchMock.mock.calls[1][1].body).messages;
    expect(retry.at(-1).content).toContain("currentProgress");
    expect(row(f.project.id, 0)?.summaryJson).toEqual(summary);
  });

  it("preserves the previous summary on invalid output and retries through the persistent job lifecycle", async () => {
    const f = fixture();
    const old = addSummary(f.project.id, 0);
    setRevision(f.project.id, 1);
    db.update(schema.projects)
      .set({ summaryGeneratedFromRevision: 0 })
      .where(eq(schema.projects.id, f.project.id))
      .run();
    addSummary(f.project.id, 1, "failed");
    const job = db
      .insert(schema.backgroundJobs)
      .values({
        jobType: "project_summary_generate",
        businessKey: "summary-retry-test",
        payloadJson: { projectId: f.project.id, memoryRevision: 1 },
        maxAttempts: 3,
      })
      .returning()
      .get();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ objective: "wrong shape" }))
      .mockResolvedValueOnce(response({ ...summary, currentTasks: null }))
      .mockResolvedValueOnce(response(summary));
    vi.stubGlobal("fetch", fetchMock);
    const handlers = {
      project_summary_generate: (
        j: { payloadJson: Record<string, unknown> },
        p: (n: number, s: string) => Promise<boolean>
      ) => handleSummaryJob(j.payloadJson, p),
    };
    expect(await processJobBatch(handlers, 1)).toEqual({
      processed: 0,
      failed: 1,
    });
    expect(row(f.project.id, 1)).toMatchObject({
      status: "failed",
      summaryJson: null,
      promptVersion: PROJECT_SUMMARY_PROMPT_VERSION,
    });
    expect(row(f.project.id, 0)).toEqual(old);
    expect(
      await f.ownerApi.projectMemory.getSummary({ projectId: f.project.id })
    ).toMatchObject({ stale: true, item: { memoryRevision: 0 } });
    expect(readProject(f.project.id)).toMatchObject({
      summaryStatus: "stale",
      summaryGeneratedFromRevision: 0,
    });
    expect(
      db
        .select()
        .from(schema.backgroundJobs)
        .where(eq(schema.backgroundJobs.id, job.id))
        .get()
    ).toMatchObject({ status: "pending", step: "retry_waiting", attempts: 1 });
    db.update(schema.backgroundJobs)
      .set({ availableAt: new Date(0) })
      .where(eq(schema.backgroundJobs.id, job.id))
      .run();
    expect(await processJobBatch(handlers, 1)).toEqual({
      processed: 1,
      failed: 0,
    });
    expect(row(f.project.id, 1)).toMatchObject({
      status: "done",
      errorMessage: null,
      summaryJson: summary,
    });
    expect(row(f.project.id, 0)).toEqual(old);
    expect(readProject(f.project.id)).toMatchObject({
      summaryStatus: "current",
      summaryGeneratedFromRevision: 1,
    });
    expect(
      db
        .select()
        .from(schema.backgroundJobs)
        .where(eq(schema.backgroundJobs.id, job.id))
        .get()
    ).toMatchObject({ status: "done", attempts: 2 });
  });

  it("skips outdated queued revisions instead of labelling new facts with an old revision", async () => {
    const f = fixture();
    setRevision(f.project.id, 2);
    const before = readProject(f.project.id);
    expect(
      await handleSummaryJob(
        { projectId: f.project.id, memoryRevision: 0 },
        async () => true
      )
    ).toMatchObject({ skipped: "stale_revision" });
    expect(fetch).not.toHaveBeenCalled();
    expect(row(f.project.id, 0)).toBeUndefined();
    expect(readProject(f.project.id)).toEqual(before);
  });

  it("retains a snapshot as history when the project changes during generation", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        setRevision(f.project.id, 1);
        return response(summary);
      })
    );
    await handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 },
      async () => true
    );
    expect(row(f.project.id, 0)?.status).toBe("done");
    expect(readProject(f.project.id)).toMatchObject({
      memoryRevision: 1,
      summaryStatus: "stale",
      summaryGeneratedFromRevision: null,
    });
    expect(
      await f.ownerApi.projectMemory.getSummary({ projectId: f.project.id })
    ).toMatchObject({ stale: true });
  });

  it("never replaces a newer current summary with an older in-flight result", async () => {
    const f = fixture();
    let newer: ReturnType<typeof addSummary>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        setRevision(f.project.id, 1);
        newer = addSummary(f.project.id, 1);
        db.update(schema.projects)
          .set({ summaryStatus: "current", summaryGeneratedFromRevision: 1 })
          .where(eq(schema.projects.id, f.project.id))
          .run();
        return response(summary);
      })
    );
    await handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 },
      async () => true
    );
    expect(row(f.project.id, 0)?.status).toBe("done");
    expect(row(f.project.id, 1)).toEqual(newer!);
    expect(readProject(f.project.id)).toMatchObject({
      summaryStatus: "current",
      summaryGeneratedFromRevision: 1,
    });
    expect(
      await f.ownerApi.projectMemory.getSummary({ projectId: f.project.id })
    ).toMatchObject({ stale: false, item: { memoryRevision: 1 } });
  });

  it("reuses successful versions without another model request or rewriting history", async () => {
    const f = fixture();
    const old = addSummary(f.project.id, 0);
    expect(
      await handleSummaryJob(
        { projectId: f.project.id, memoryRevision: 0 },
        async () => true
      )
    ).toMatchObject({ skipped: "completed" });
    expect(fetch).not.toHaveBeenCalled();
    expect(row(f.project.id, 0)).toEqual(old);
  });

  it("accepts genuinely empty summaries without inventing placeholder facts", async () => {
    const f = fixture();
    const empty = Object.fromEntries(
      Object.keys(summary).map(k => [k, k === "objective" ? "" : []])
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(empty)));
    await handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 },
      async () => true
    );
    expect(row(f.project.id, 0)?.summaryJson).toEqual(empty);
    expect(row(f.project.id, 0)?.evidenceJson).toEqual([]);
  });

  it("rejects malformed JSON and over-limit fields instead of saving an empty success", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(response("not JSON"))
        .mockResolvedValueOnce(
          response({ ...summary, objective: "x".repeat(3001) })
        )
    );
    await expect(
      handleSummaryJob(
        { projectId: f.project.id, memoryRevision: 0 },
        async () => true
      )
    // llm.ts 改为透传真实校验错误（ZodError JSON），断言改为失败本身而非固定文案
    ).rejects.toThrow();
    expect(row(f.project.id, 0)).toMatchObject({
      status: "failed",
      summaryJson: null,
    });
    expect(readProject(f.project.id).summaryGeneratedFromRevision).toBeNull();
  });

  it("leaves manual project work available when the model is unavailable", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("isolated provider unavailable"))
    );
    await expect(
      handleSummaryJob(
        { projectId: f.project.id, memoryRevision: 0 },
        async () => true
      )
    ).rejects.toThrow("网络请求失败");
    expect(row(f.project.id, 0)?.status).toBe("failed");
    const overview = await f.ownerApi.project.getOverview({
      projectId: f.project.id,
    });
    const created = await f.memberApi.requirement.create({
      projectId: f.project.id,
      title: "模型失败后仍能手工维护",
      priority: "medium",
      expectedProjectVersion: overview.project.version,
    });
    expect(created.title).toBe("模型失败后仍能手工维护");
    expect(overview.project.id).toBe(f.project.id);
    expect(row(f.project.id, 0)?.status).toBe("failed");
  });

  it("does not let a late failed attempt invalidate a concurrently successful version", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        db.update(schema.projectSummaries)
          .set({ status: "done", summaryJson: summary, errorMessage: null })
          .where(eq(schema.projectSummaries.projectId, f.project.id))
          .run();
        db.update(schema.projects)
          .set({ summaryStatus: "current", summaryGeneratedFromRevision: 0 })
          .where(eq(schema.projects.id, f.project.id))
          .run();
        throw new Error("late failed request");
      })
    );
    await expect(
      handleSummaryJob(
        { projectId: f.project.id, memoryRevision: 0 },
        async () => true
      )
    ).rejects.toThrow("网络请求失败");
    expect(row(f.project.id, 0)).toMatchObject({
      status: "done",
      summaryJson: summary,
      errorMessage: null,
    });
    expect(readProject(f.project.id)).toMatchObject({
      summaryStatus: "current",
      summaryGeneratedFromRevision: 0,
    });
  });

  it("does not save an expired worker result", async () => {
    const f = fixture();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(summary)));
    await expect(
      handleSummaryJob(
        { projectId: f.project.id, memoryRevision: 0 },
        async n => n !== 85
      )
    ).rejects.toThrow("执行权");
    expect(row(f.project.id, 0)).toMatchObject({
      status: "pending",
      summaryJson: null,
    });
    expect(readProject(f.project.id).summaryStatus).not.toBe("current");
  });

  it("does not alter summary history or call the model when ownership is already lost", async () => {
    const f = fixture();
    const existing = addSummary(f.project.id, 0, "failed");
    await expect(handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 }, async () => false
    )).rejects.toThrow("执行权");
    expect(row(f.project.id, 0)).toEqual(existing);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps a replacement worker's pending summary intact after late ownership loss", async () => {
    const f = fixture();
    let replacement: unknown;
    vi.stubGlobal("fetch", vi.fn(async () => {
      db.update(schema.projectSummaries).set({ model: "replacement-worker", errorMessage: null })
        .where(eq(schema.projectSummaries.projectId, f.project.id)).run();
      replacement = row(f.project.id, 0);
      return response(summary);
    }));
    await expect(handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 }, async n => n !== 85
    )).rejects.toThrow("执行权");
    expect(row(f.project.id, 0)).toEqual(replacement);
    expect(readProject(f.project.id).summaryStatus).not.toBe("current");
  });

  it("does not turn a late provider error into failure of a replacement execution", async () => {
    const f = fixture();
    let replacement: unknown;
    vi.stubGlobal("fetch", vi.fn(async () => {
      db.update(schema.projectSummaries).set({ model: "replacement-after-timeout", errorMessage: null })
        .where(eq(schema.projectSummaries.projectId, f.project.id)).run();
      replacement = row(f.project.id, 0);
      throw new Error("old request timed out");
    }));
    await expect(handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 }, async n => n !== 90
    )).rejects.toThrow("网络请求失败");
    expect(row(f.project.id, 0)).toEqual(replacement);
  });

  it("rolls back summary and current-pointer changes together if index enqueue fails", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => response(summary))
    );
    sqlite.exec(
      "CREATE TEMP TRIGGER summary_index_failure BEFORE INSERT ON background_jobs WHEN NEW.job_type='project_search_index' BEGIN SELECT RAISE(ABORT, 'isolated index failure'); END"
    );
    try {
      await expect(
        handleSummaryJob(
          { projectId: f.project.id, memoryRevision: 0 },
          async () => true
        )
      ).rejects.toThrow("isolated index failure");
      expect(row(f.project.id, 0)).toMatchObject({
        status: "failed",
        summaryJson: null,
      });
      expect(readProject(f.project.id)).toMatchObject({
        summaryStatus: "stale",
        summaryGeneratedFromRevision: null,
      });
    } finally {
      sqlite.exec("DROP TRIGGER summary_index_failure");
    }
    await handleSummaryJob(
      { projectId: f.project.id, memoryRevision: 0 },
      async () => true
    );
    expect(row(f.project.id, 0)?.status).toBe("done");
  });

  it("keeps member/viewer regeneration forbidden and validates job identifiers", async () => {
    const f = fixture();
    for (const api of [f.memberApi, f.viewerApi])
      await expect(
        api.projectMemory.regenerateSummary({ projectId: f.project.id })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const memoryRevision of [-1, NaN, 0.5])
      await expect(
        handleSummaryJob(
          { projectId: f.project.id, memoryRevision },
          async () => true
        )
      ).rejects.toThrow("无效");
    expect(fetch).not.toHaveBeenCalled();
    expect(db.select().from(schema.projectSummaries).all()).toHaveLength(0);
    await f.ownerApi.projectMemory.regenerateSummary({
      projectId: f.project.id,
    });
    expect(
      db.select().from(schema.backgroundJobs).get()?.businessKey
    ).toContain(PROJECT_SUMMARY_PROMPT_VERSION);
    expect(sqlite.pragma("quick_check", { simple: true })).toBe("ok");
    expect(sqlite.pragma("foreign_key_check")).toHaveLength(0);
  });

});

describe("evidence attachment and rejection compatibility", () => {
  function attachment() {
    const f = fixture();
    const item = f.add(requirement);
    const target = db.insert(schema.requirements).values({
      projectId: f.project.id, code: "REQ-001", title: "Existing requirement",
      createdBy: f.owner.id,
    }).returning().get();
    return { ...f, item, target, input: { ...item, existingEntityId: target.id } };
  }

  it("attaches once with the original evidence, audit and summary semantics", async () => {
    const f = attachment();
    const api = f.ownerApi.projectMemory;
    expect(await api.acceptAiCandidate(f.input)).toMatchObject({
      entityType: "requirement", entityId: f.target.id,
      nextRevision: f.project.memoryRevision + 1,
    });
    expect(db.select().from(schema.requirements).get()).toEqual(f.target);
    expect(db.select().from(schema.evidenceLinks).all()).toMatchObject([
      { projectId: f.project.id, entityType: "requirement", entityId: f.target.id, sourceDocumentId: f.source.id },
    ]);
    expect(db.select().from(schema.projectAiCandidates).get()).toMatchObject({
      status: "accepted", targetMode: "attach_evidence", version: 1,
      acceptedEntityId: f.target.id, evidenceQuote,
    });
    expect(db.select().from(schema.auditLogs).get()).toMatchObject({
      action: "requirement.ai_evidence_attached", source: "human",
      beforeJson: null, afterJson: null,
    });
    expect(db.select().from(schema.backgroundJobs).all()).toMatchObject([
      { businessKey: `project-summary:${f.project.id}:1:${PROJECT_SUMMARY_PROMPT_VERSION}` },
    ]);
    const before = snapshot();
    await expect(api.acceptAiCandidate(f.input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(before);
  });

  it.each(["missing", "deleted", "cross-project"] as const)(
    "rejects a %s attachment target without writes",
    async mode => {
      const f = attachment();
      let targetId = f.target.id;
      if (mode === "missing") targetId = 999999;
      if (mode === "deleted")
        db.update(schema.requirements).set({ deletedAt: new Date() })
          .where(eq(schema.requirements.id, targetId)).run();
      if (mode === "cross-project") {
        const other = db.insert(schema.projects).values({
          code: "OTHER", name: "Other project", customerGroupId: f.group.id,
          ownerUserId: f.owner.id,
        }).returning().get();
        db.update(schema.requirements).set({ projectId: other.id })
          .where(eq(schema.requirements.id, targetId)).run();
      }
      const before = snapshot();
      await expect(f.ownerApi.projectMemory.acceptAiCandidate({
        ...f.input, existingEntityId: targetId,
      })).rejects.toThrow();
      expect(snapshot()).toEqual(before);
    }
  );

  it.each([
    ["outbox", "BEFORE INSERT ON domain_outbox"],
    ["candidate", "BEFORE UPDATE ON project_ai_candidates"],
    ["summary", "BEFORE INSERT ON background_jobs"],
  ])("rolls back attachment writes after a %s storage failure", async (_name, clause) => {
    const f = attachment();
    sqlite.exec(`CREATE TRIGGER fail_attachment ${clause}
      BEGIN SELECT RAISE(ABORT, 'synthetic attachment failure'); END`);
    const before = snapshot();
    await expect(f.ownerApi.projectMemory.acceptAiCandidate(f.input)).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });

  it("rejects only the pending candidate and preserves project records and side effects", async () => {
    const f = fixture();
    const item = f.add(requirement);
    const input = { candidateId: item.candidateId, expectedVersion: 0, reason: "  Not needed  " };
    const before = snapshot();
    await expect(f.memberApi.projectMemory.rejectAiCandidate(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(snapshot()).toEqual(before);
    await expect(f.ownerApi.projectMemory.rejectAiCandidate({ ...input, expectedVersion: 1 }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(before);
    expect(await f.ownerApi.projectMemory.rejectAiCandidate(input)).toEqual({ ok: true });
    const after = snapshot();
    const { project_ai_candidates: oldCandidates, ...oldSideEffects } = before;
    const { project_ai_candidates: rejectedCandidates, ...newSideEffects } = after;
    expect(newSideEffects).toEqual(oldSideEffects);
    expect(oldCandidates).not.toEqual(rejectedCandidates);
    expect(db.select().from(schema.projectAiCandidates).get()).toMatchObject({
      id: item.candidateId, status: "rejected", reviewReason: "Not needed",
      reviewedBy: f.owner.id, version: 1,
    });
    await expect(f.ownerApi.projectMemory.rejectAiCandidate(input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(f.ownerApi.projectMemory.acceptAiCandidate(item)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(after);
    await expect(f.ownerApi.projectMemory.rejectAiCandidate({ ...input, candidateId: 999999 }))
      .rejects.toMatchObject({ code: "NOT_FOUND", message: "候选不存在" });
    expect(snapshot()).toEqual(after);
  });
});

it.each([
  { plannedStartDate: null, dueDate: "2026-03-01" },
  { plannedStartDate: "2026-02-30", dueDate: "2026-03-01" },
  { plannedStartDate: "2026-03-02", dueDate: "2026-03-01" },
])("rejects invalid AI task dates without changing facts or review state: %j", async dates => {
  const f = fixture();
  const accept = f.ownerApi.projectMemory.acceptAiCandidate;
  const parent = await accept(f.add(phase));
  const req = await accept(f.add(requirement));
  const candidate = f.add({ ...task, ...dates, requirementCandidateKeys: [], dependsOnKeys: [], requirementIds: [req.entityId] });
  const before = snapshot();
  await expect(accept({ ...candidate, phaseId: parent.entityId })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(snapshot()).toEqual(before);
});
