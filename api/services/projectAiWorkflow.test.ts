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
  handleSummaryJob,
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

describe("acceptance regressions from real review", () => {
  it("resolves artifact, test and deployment progress to the owning version in the same project", async () => {
    const f=fixture();
    const version=db.insert(schema.deliveryVersions).values({projectId:f.project.id,versionNo:"V0.1",name:"合成交付",scope:"合成范围",createdBy:f.owner.id}).returning().get();
    const artifact=db.insert(schema.deliveryArtifacts).values({deliveryVersionId:version.id,artifactType:"document",name:"合成文档",createdBy:f.owner.id}).returning().get();
    const test=db.insert(schema.deliveryTestRecords).values({deliveryVersionId:version.id,name:"合成测试",createdBy:f.owner.id}).returning().get();
    const deployment=db.insert(schema.deploymentRecords).values({deliveryVersionId:version.id,environmentType:"test",environmentName:"合成环境",deployedAt:when,deployedBy:f.owner.id}).returning().get();
    for(const [type,id] of [["delivery_artifact",artifact.id],["test_record",test.id],["deployment_record",deployment.id]] as const)db.insert(schema.projectEvents).values({projectId:f.project.id,eventType:"delivery",targetType:type,targetId:id,title:type,occurredAt:when,uniqueKey:type,createdBy:f.owner.id}).run();
    const progress=await f.ownerApi.projectMemory.progressTimeline({projectId:f.project.id,categories:["delivery"]});
    expect(progress.items.flatMap(item=>item.targetRefs)).toHaveLength(3);
    for(const item of progress.items.flatMap(item=>item.targetRefs))expect(item.parent).toEqual({type:"delivery_version",id:version.id});
    expect(progress.items[0].counts.deliveries).toBe(1);
    await expect(f.viewerApi.projectMemory.progressTimeline({projectId:f.project.id,categories:["delivery"]})).resolves.toMatchObject({items:expect.any(Array)});
  });
  it("keeps dependent tasks pending after real evidence validation drops an unsupported requirement", async () => {
    const f=fixture();const recent=f.run;
    const base={version:1,sourceDocumentId:f.source.id,evidenceQuote,evidenceLocator:{kind:"text",start:0,end:evidenceQuote.length}};
    const spy=vi.spyOn(llm,"chatJson").mockResolvedValue({candidates:[{...base,...requirement,evidenceQuote:"Synthetic quotation absent from the document"},{...base,...task}]});
    try {
      const result=await handleCandidateExtractJob({aiRunId:recent.id},async()=>true);
      expect(result).toMatchObject({received:2,accepted:1,discardedWithoutEvidence:1});
      const page=await f.ownerApi.projectMemory.aiReviewQueue({projectId:f.project.id,type:"action_item",limit:1});
      expect(page.items[0].missingDependencyKeys.sort()).toEqual(["phase","req"]);
      expect(db.select().from(schema.requirements).all()).toHaveLength(0);
      expect(db.select().from(schema.projectPlanItems).all()).toHaveLength(0);
    } finally {spy.mockRestore();}
  });
  it("reports a discarded requirement dependency even on a filtered one-item page", async () => {
    const f=fixture();f.add(phase);f.add(task);
    const before=snapshot();
    const page=await f.ownerApi.projectMemory.aiReviewQueue({projectId:f.project.id,type:"action_item",limit:1});
    expect(page.items).toHaveLength(1);expect(page.items[0].missingDependencyKeys).toEqual(["req"]);
    await expect(f.viewerApi.projectMemory.aiReviewQueue({projectId:f.project.id})).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(snapshot()).toEqual(before);
  });
  it("does not silently lose task dependencies through single-item confirmation", async () => {
    const f=fixture();const item=f.add(task);
    const phaseRow=db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"phase",code:"PHASE-001",title:"既有阶段",createdBy:f.owner.id}).returning().get();
    const before=snapshot();
    await expect(f.ownerApi.projectMemory.acceptAiCandidate({...item,phaseId:phaseRow.id})).rejects.toThrow(/关联|审核/);
    expect(snapshot()).toEqual(before);
  });
  it("preserves explicit formal requirement links after a human replaces unavailable suggestions", async () => {
    const f=fixture();const item=f.add(task);
    const phaseRow=db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"phase",code:"PHASE-001",title:"既有阶段",createdBy:f.owner.id}).returning().get();
    const req=db.insert(schema.requirements).values({projectId:f.project.id,code:"REQ-001",title:"既有需求",createdBy:f.owner.id}).returning().get();
    const original=db.select().from(schema.projectAiCandidates).where(eq(schema.projectAiCandidates.id,item.candidateId)).get()!;
    const result=await f.ownerApi.projectMemory.acceptAiCandidate({...item,phaseId:phaseRow.id,editedPayload:{...original.payloadJson,dependsOnKeys:[],phaseCandidateKey:null,requirementCandidateKeys:[],requirementIds:[req.id]}});
    expect(db.select().from(schema.projectTaskRequirementLinks).get()).toMatchObject({projectId:f.project.id,taskId:result.entityId,requirementId:req.id});
    expect(db.select().from(schema.projectAiCandidates).where(eq(schema.projectAiCandidates.id,item.candidateId)).get()).toMatchObject({status:"accepted",evidenceQuote});
    const processed=await f.ownerApi.projectMemory.aiReviewQueue({projectId:f.project.id,view:"processed"});
    expect(processed.items.find(row=>row.id===item.candidateId)?.missingDependencyKeys).toEqual([]);
    sqlite.exec("UPDATE project_events SET metadata_json=NULL WHERE target_type='project_task'");
    const historicalRows=db.select().from(schema.projectEvents).all();
    const legacy=await f.ownerApi.projectMemory.progressTimeline({projectId:f.project.id});
    expect(legacy.items[0].origin).toBe("ai_confirmed");
    expect(legacy.items[0].sourceRefs).toEqual([{id:f.source.id,title:f.source.title}]);
    expect(db.select().from(schema.projectEvents).all()).toEqual(historicalRows);
  });
  it("filters historical manual and AI task/delivery events without rewriting old records", async () => {
    const f=fixture();
    for(const [eventType,targetType,title] of [["project_state","project_task","AI任务变化"],["project_state","project_plan_item","人工计划变化"],["project_state","delivery_version","AI交付变化"],["delivery","delivery_version","人工交付变化"],["project_state","project","项目阶段变化"]])db.insert(schema.projectEvents).values({projectId:f.project.id,eventType,targetType,targetId:1,title,occurredAt:when,uniqueKey:title,createdBy:f.owner.id}).run();
    const titles=async(category:"task"|"delivery"|"project_state")=>(await f.ownerApi.projectMemory.progressTimeline({projectId:f.project.id,categories:[category]})).items.flatMap(item=>item.details.map(detail=>detail.title)).sort();
    expect(await titles("task")).toEqual(["AI任务变化","人工计划变化"].sort());
    expect(await titles("delivery")).toEqual(["AI交付变化","人工交付变化"].sort());
    expect(await titles("project_state")).toEqual(["项目阶段变化"]);
    expect(db.select().from(schema.projectEvents).all()).toHaveLength(5);
  });
});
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
    ).rejects.toThrow("校验失败");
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
