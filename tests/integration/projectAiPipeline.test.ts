import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { and, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import * as schema from "@db/schema";
import { ProjectAiOutputSchema } from "@contracts/projectMemoryAi";

// Bind the production query functions to a separate real SQLite connection so
// this suite cannot reuse authHttp's fixture.sqlite. No SQL/results are mocked.
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "project-ai-pipeline.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

// Enable this fixture's features. Identity, HTTP, queues, worker handlers and
// acceptance transactions are real; no production service/scheduler starts.
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectMemoryAi: true,
    featureProjectDocumentParse: true, featureProjectAiOrganizer: true,
    projectMemoryAiAudience: "owners" } };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import * as llm from "../../api/lib/llm";
import { PARSER_VERSION, PROJECT_AI_PROMPT_VERSION, workspaceAiJobHandlers } from "../../api/services/projectMemoryAi";
import { processJobBatch } from "../../api/services/workspaceWorker";

// The existing foundation runner/OS sandbox provides the guarded fixture root.
// Calls dispatch via Hono's HTTP adapter, not a TCP listener or a browser.
const app = createApp(), db = getDb(), sqlite = getSqliteClient();
const quote = "本期需求：客户资料缺失字段保持为空，确认后再写入正式需求。";
const sourceText = `隔离会议资料\n${quote}\n以上内容尚需负责人核对。`;
const handlers = { project_candidate_extract: workspaceAiJobHandlers.project_candidate_extract };
const organizeHandlers = { project_organize: workspaceAiJobHandlers.project_organize };

function api(token?: string, observe?: (response: Response) => void) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(String(input), init));
      observe?.(response);
      return response;
    },
  })] });
}

beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw new Error("Refusing to reuse a populated pipeline database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(Object.fromEntries(
    Object.entries(schema).filter(([name]) => name !== "evidenceLinks")
  ));
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  // Preserve the real evidence-link CHECK constraint, rather than an ORM-only
  // version that accepts entity types rejected by the shipped migration.
  const migration = readFileSync(new URL("../../db/migrate-workspace-memory.ts", import.meta.url), "utf8");
  const evidenceSql = migration.match(
    /CREATE TABLE IF NOT EXISTS evidence_links \([\s\S]*?\n {4}\);[\s\S]*?CREATE INDEX IF NOT EXISTS idx_evidence_links_project[^;]*;/
  )?.[0];
  if (!evidenceSql) throw new Error("Production evidence migration fixture is missing");
  sqlite.exec(evidenceSql);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT ai_pipeline"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO ai_pipeline; RELEASE ai_pipeline");
});
afterAll(() => sqlite.close());

async function fixture() {
  const addUser = (username: string) => db.insert(schema.users).values({
    username, displayName: username, status: "approved", passwordHash: "fixture-not-used-for-login",
  }).returning().get();
  const owner = addUser("pipeline-owner"), member = addUser("pipeline-member"), viewer = addUser("pipeline-viewer");
  const outsider = addUser("pipeline-other-owner"), zeroGrant = addUser("pipeline-zero-grant");
  const group = db.insert(schema.customerGroups).values({ name: "隔离合成客户", normalizedName: "pipeline-fixture" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "PIPE-001", name: "隔离项目",
    customerGroupId: group.id, ownerUserId: owner.id, accessLevel: "confidential" }).returning().get();
  const otherProject = db.insert(schema.projects).values({ code: "PIPE-002", name: "另一隔离项目",
    customerGroupId: group.id, ownerUserId: outsider.id, accessLevel: "confidential" }).returning().get();
  for (const [user, role, grant] of [[owner, "developer", 1], [member, "developer", 1],
    [viewer, "observer", 1], [zeroGrant, "developer", 0]] as const) {
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: user.id, role,
      canViewConfidential: grant, createdBy: owner.id }).run();
  }
  const addSource = (projectId: number, createdBy: number) => {
    const source = db.insert(schema.sourceDocuments).values({ projectId, customerGroupId: group.id,
      sourceType: "meeting", title: "合成会议", contentText: sourceText,
      occurredAt: new Date("2026-11-30T01:00:00Z"), createdBy }).returning().get();
    db.insert(schema.sourceDocumentExtractions).values({ sourceDocumentId: source.id, status: "ready",
      parserType: "text", parserVersion: "pipeline-fixture", contentText: sourceText }).run();
    return source;
  };
  const source = addSource(project.id, owner.id), foreignSource = addSource(otherProject.id, outsider.id);
  const ownerToken = await issueAccessToken(owner.id, owner.tokenVersion);
  return { owner, member, project, source, foreignSource, ownerToken,
    ownerApi: api(ownerToken), memberApi: api(await issueAccessToken(member.id, member.tokenVersion)),
    viewerApi: api(await issueAccessToken(viewer.id, viewer.tokenVersion)),
    outsiderApi: api(await issueAccessToken(outsider.id, outsider.tokenVersion)),
    zeroGrantApi: api(await issueAccessToken(zeroGrant.id, zeroGrant.tokenVersion)),
    input: { projectId: project.id, sourceDocumentIds: [source.id] } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
function modelOutput(f: Fixture) {
  return ProjectAiOutputSchema.parse({ candidates: [{ type: "requirement", version: 1,
    operation: "create", sourceDocumentId: f.source.id, evidenceQuote: quote,
    // The extraction handler must replace these model-supplied offsets.
    evidenceLocator: { kind: "text", start: 0, end: 1 }, title: "模型建议标题",
    customerStatement: "缺失字段留空", businessValue: "避免伪造资料", priority: "high" }] });
}
function model(f: Fixture) {
  return vi.spyOn(llm, "chatJson").mockResolvedValue(modelOutput(f));
}
function candidates() { return db.select().from(schema.projectAiCandidates).all(); }
function extractionJob() {
  return db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.jobType, "project_candidate_extract")).get()!;
}
function reviewState() {
  return Object.fromEntries(["projects", "project_ai_candidates", "requirements", "evidence_links", "audit_logs",
    "project_events", "domain_outbox", "background_jobs"].map(table =>
    [table, sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
}
async function generated(f: Fixture) {
  const provider = model(f);
  const run = await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
  expect(candidates()).toHaveLength(0);
  expect(db.select().from(schema.requirements).all()).toHaveLength(0);
  expect(await processJobBatch(handlers, 1)).toEqual({ processed: 1, failed: 0 });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(candidates()).toHaveLength(1);
  return { run, candidate: candidates()[0], provider };
}
function reviewInput(candidate: ReturnType<typeof candidates>[number]) {
  return { candidateId: candidate.id, expectedVersion: candidate.version, targetMode: "confirm" as const,
    editedPayload: { ...candidate.payloadJson, title: "负责人核对后的需求", priority: "medium" } };
}
function assertAccepted(f: Fixture, candidateId: number) {
  const requirement = db.select().from(schema.requirements).get()!;
  expect(db.select().from(schema.requirements).all()).toHaveLength(1);
  expect(requirement).toMatchObject({ projectId: f.project.id, title: "负责人核对后的需求", priority: "medium", status: "confirmed" });
  expect(candidates()[0]).toMatchObject({ id: candidateId, status: "accepted", version: 1,
    reviewedBy: f.owner.id, acceptedEntityType: "requirement", acceptedEntityId: requirement.id,
    sourceDocumentId: f.source.id, evidenceQuote: quote });
  expect(candidates()[0].reviewedAt).toBeInstanceOf(Date);
  expect(db.select().from(schema.evidenceLinks).all()).toEqual([expect.objectContaining({
    projectId: f.project.id, entityType: "requirement", entityId: requirement.id, sourceDocumentId: f.source.id,
  })]);
  expect(db.select().from(schema.auditLogs).all()).toEqual([expect.objectContaining({
    actorUserId: f.owner.id, action: "requirement.ai_candidate_accepted", source: "ai_accept", entityId: requirement.id,
  })]);
  expect(db.select().from(schema.projectEvents).all()).toEqual([expect.objectContaining({
    projectId: f.project.id, uniqueKey: `project-ai-candidate:${candidateId}:accepted`, targetId: requirement.id,
  })]);
  expect(db.select().from(schema.domainOutbox).all()).toEqual([expect.objectContaining({
    uniqueKey: `memory:project-ai-candidate:${candidateId}:accepted`, aggregateId: requirement.id,
  })]);
  expect(db.select().from(schema.projects).where(eq(schema.projects.id, f.project.id)).get())
    .toMatchObject({ version: 1, memoryRevision: 1, summaryStatus: "stale" });
  expect(db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.jobType, "project_summary_generate")).all())
    .toEqual([expect.objectContaining({ payloadJson: { projectId: f.project.id, memoryRevision: 1 }, status: "pending" })]);
}

// The project page uses this organizer entry, rather than requestAiAnalysis.
// Reuse an already parsed source; parsing formats/OCR remain separate tests.
async function organizeFixture() {
  const f = await fixture();
  db.update(schema.sourceDocumentExtractions).set({ parserVersion: PARSER_VERSION,
    fileSha256: f.source.fileSha256 ?? null })
    .where(eq(schema.sourceDocumentExtractions.sourceDocumentId, f.source.id)).run();
  return { ...f, organizeInput: { ...f.input, expectedMemoryRevision: f.project.memoryRevision } };
}
function organizeJobs() {
  return db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.jobType, "project_organize")).all();
}
function organizeState() {
  return { ...reviewState(), runs: db.select().from(schema.projectAiRuns).all(),
    extractions: db.select().from(schema.sourceDocumentExtractions).all() };
}

describe("project organize main entry: queue recovery and HTTP pipeline", () => {
  it("allows the new owner to confirm an existing organizer batch after transfer", async () => {
    const f = await organizeFixture();
    model(f);
    const run = await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput);
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 1, failed: 0 });
    const candidate = candidates()[0];
    const project = await f.ownerApi.project.get.query({ projectId: f.project.id });
    await f.ownerApi.project.transferOwner.mutate({
      projectId: f.project.id, ownerUserId: f.member.id, expectedVersion: project.project.version,
    });
    const input = {
      projectId: f.project.id,
      aiRunId: run.id,
      expectedMemoryRevision: f.project.memoryRevision,
      items: [{ candidateId: candidate.id, expectedVersion: candidate.version, targetMode: "confirm" as const }],
    };
    await expect(f.ownerApi.projectMemory.commitAiReviewBatch.mutate(input))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await f.memberApi.projectMemory.commitAiReviewBatch.mutate(input);
    expect(candidates()[0]).toMatchObject({ status: "accepted", reviewedBy: f.member.id });
  });

  it("runs the organizer through the real worker to a nonempty candidate and human-confirmed requirement", async () => {
    const f = await organizeFixture(), provider = model(f);
    const run = await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput);
    expect(run).toMatchObject({ status: "parsing", sourceScopeJson: [f.source.id],
      baseMemoryRevision: f.project.memoryRevision, createdBy: f.owner.id });
    expect(organizeJobs()).toEqual([expect.objectContaining({ status: "pending", attempts: 0,
      businessKey: `project-organize:${run.id}:${PROJECT_AI_PROMPT_VERSION}`, payloadJson: { aiRunId: run.id } })]);
    expect(candidates()).toHaveLength(0);
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(String(provider.mock.calls[0][0][1].content)).toContain(sourceText);
    expect(db.select().from(schema.sourceDocumentExtractions).all()).toHaveLength(2);
    expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ id: run.id, status: "done" });
    expect(organizeJobs()[0]).toMatchObject({ status: "done", attempts: 1,
      resultJson: { aiRunId: run.id, received: 1, accepted: 1, discardedWithoutEvidence: 0 } });
    expect(candidates()).toHaveLength(1);
    const candidate = candidates()[0];
    expect(candidate).toMatchObject({ aiRunId: run.id, status: "pending", evidenceQuote: quote,
      evidenceLocatorJson: { kind: "text", start: sourceText.indexOf(quote), end: sourceText.indexOf(quote) + quote.length } });
    expect(await f.ownerApi.projectMemory.aiInbox.query({ projectId: f.project.id, status: "pending" })).toHaveLength(1);
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    assertAccepted(f, candidate.id);
  });

  it("repairs organizer enqueue failure on concurrent HTTP retries using the original run and business key", async () => {
    const f = await organizeFixture(), provider = model(f);
    sqlite.exec("CREATE TEMP TRIGGER organize_job_fault BEFORE INSERT ON background_jobs WHEN NEW.job_type='project_organize' BEGIN SELECT RAISE(ABORT, 'fixture organizer queue unavailable'); END");
    try {
      await expect(f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput))
        .rejects.toMatchObject({ data: { code: "INTERNAL_SERVER_ERROR" } });
      expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(1);
      expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ status: "parsing" });
      expect(organizeJobs()).toHaveLength(0);
      expect(provider).not.toHaveBeenCalled();
    } finally { sqlite.exec("DROP TRIGGER organize_job_fault"); }
    const original = db.select().from(schema.projectAiRuns).get()!;
    const retries = await Promise.all([
      f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput),
      api(f.ownerToken).projectMemory.requestProjectOrganize.mutate({ ...f.organizeInput,
        sourceDocumentIds: [f.source.id, f.source.id] }),
    ]);
    expect(retries.map(run => run.id)).toEqual([original.id, original.id]);
    expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(1);
    expect(organizeJobs()).toEqual([expect.objectContaining({ status: "pending", attempts: 0,
      businessKey: `project-organize:${original.id}:${PROJECT_AI_PROMPT_VERSION}`,
      payloadJson: { aiRunId: original.id } })]);
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(candidates()).toHaveLength(1);
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidates()[0]));
    assertAccepted(f, candidates()[0].id);
  });

  it("deduplicates a lost-response retry and leaves a completed run unchanged without a second model call", async () => {
    const f = await organizeFixture(), provider = model(f);
    const lost = api(f.ownerToken, () => { throw new Error("fixture organizer response discarded after commit"); });
    await expect(lost.projectMemory.requestProjectOrganize.mutate(f.organizeInput)).rejects.toThrow();
    const original = db.select().from(schema.projectAiRuns).get()!, queued = organizeState();
    expect(organizeJobs()).toHaveLength(1);
    expect((await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput)).id).toBe(original.id);
    expect(organizeState()).toEqual(queued);
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 1, failed: 0 });
    const done = organizeState();
    expect(await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput))
      .toMatchObject({ id: original.id, status: "done" });
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 0, failed: 0 });
    expect(organizeState()).toEqual(done);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each(["pending", "running", "failed", "done"] as const)(
    "preserves an existing %s job when the run is still parsing", async status => {
      const f = await organizeFixture();
      const run = await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput);
      // Compatibility snapshots, not a lease/restart simulation.
      db.update(schema.backgroundJobs).set({ status, attempts: 2, step: "fixture-existing-job" })
        .where(eq(schema.backgroundJobs.id, organizeJobs()[0].id)).run();
      const before = organizeState();
      expect(await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput)).toEqual(run);
      expect(organizeState()).toEqual(before);
    });

  it.each(["done", "pending", "running", "waiting_review"] as const)(
    "does not invent an organizer task for an existing %s run without its original job", async status => {
      const f = await organizeFixture();
      sqlite.exec("CREATE TEMP TRIGGER organize_job_fault BEFORE INSERT ON background_jobs WHEN NEW.job_type='project_organize' BEGIN SELECT RAISE(ABORT, 'fixture organizer queue unavailable'); END");
      try { await expect(f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput)).rejects.toThrow(); }
      finally { sqlite.exec("DROP TRIGGER organize_job_fault"); }
      const original = db.select().from(schema.projectAiRuns).get()!;
      // These other statuses are intentionally outside parsing-without-job repair.
      db.update(schema.projectAiRuns).set({ status }).where(eq(schema.projectAiRuns.id, original.id)).run();
      const before = organizeState();
      expect(await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput))
        .toMatchObject({ id: original.id, status });
      expect(organizeState()).toEqual(before);
    });

  it("keeps a real low-confidence source waiting for human review without requeueing or calling the model", async () => {
    const f = await organizeFixture(), provider = model(f);
    db.update(schema.sourceDocumentExtractions).set({ status: "needs_review" })
      .where(eq(schema.sourceDocumentExtractions.sourceDocumentId, f.source.id)).run();
    const run = await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput);
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ id: run.id, status: "waiting_review" });
    expect(organizeJobs()[0]).toMatchObject({ status: "done", resultJson: {
      aiRunId: run.id, status: "waiting_review", sourceDocumentId: f.source.id } });
    const before = organizeState();
    expect((await f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput)).status).toBe("waiting_review");
    expect(await processJobBatch(organizeHandlers, 1)).toEqual({ processed: 0, failed: 0 });
    expect(organizeState()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });

  it("rejects forbidden identities, stale revisions, foreign/archived sources and invalid inputs before persistence", async () => {
    const f = await organizeFixture(), before = organizeState();
    for (const [client, code] of [[api(), "UNAUTHORIZED"], [f.viewerApi, "FORBIDDEN"],
      [f.outsiderApi, "NOT_FOUND"], [f.zeroGrantApi, "NOT_FOUND"]] as const) {
      await expect(client.projectMemory.requestProjectOrganize.mutate(f.organizeInput))
        .rejects.toMatchObject({ data: { code } });
      expect(organizeState()).toEqual(before);
    }
    const rejectedInputs: Array<[Partial<typeof f.organizeInput>, string]> = [
      [{ expectedMemoryRevision: f.project.memoryRevision + 1 }, "CONFLICT"],
      [{ sourceDocumentIds: [f.foreignSource.id] }, "BAD_REQUEST"], [{ sourceDocumentIds: [] }, "BAD_REQUEST"],
      [{ expectedMemoryRevision: -1 }, "BAD_REQUEST"],
    ];
    for (const [patch, code] of rejectedInputs) {
      await expect(f.ownerApi.projectMemory.requestProjectOrganize.mutate({ ...f.organizeInput, ...patch }))
        .rejects.toMatchObject({ data: { code } });
      expect(organizeState()).toEqual(before);
    }
    db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, f.source.id)).run();
    const archived = organizeState();
    await expect(f.ownerApi.projectMemory.requestProjectOrganize.mutate(f.organizeInput))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(organizeState()).toEqual(archived);
    expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(0);
    expect(organizeJobs()).toHaveLength(0);
  });
});

describe("project AI HTTP → real queue/worker → generated candidate → human acceptance", () => {
  it("generates a nonempty candidate, locates real evidence and commits human edits with all side effects", async () => {
    const f = await fixture();
    const { run, candidate, provider } = await generated(f);
    expect(run).toMatchObject({ status: "pending", sourceScopeJson: [f.source.id], createdBy: f.owner.id,
      model: llm.LLM_CONFIG.model });
    expect(run.promptVersion).toBeTruthy();
    expect(run.inputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ id: run.id, status: "done" });
    expect(extractionJob()).toMatchObject({ status: "done", attempts: 1, resultJson: { aiRunId: run.id,
      received: 1, accepted: 1, discardedWithoutEvidence: 0 } });
    expect(candidate).toMatchObject({ aiRunId: run.id, evidenceQuote: quote, status: "pending",
      evidenceLocatorJson: { kind: "text", start: sourceText.indexOf(quote), end: sourceText.indexOf(quote) + quote.length } });
    expect(String(provider.mock.calls[0][0][1].content)).toContain(sourceText);
    expect(await f.ownerApi.projectMemory.aiInbox.query({ projectId: f.project.id, status: "pending" }))
      .toHaveLength(1);
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    assertAccepted(f, candidate.id);
  });

  it("reuses the same run/job for duplicate requests and a retry after the response was lost", async () => {
    const f = await fixture();
    const lost = api(f.ownerToken, () => { throw new Error("fixture response discarded after commit"); });
    await expect(lost.projectMemory.requestAiAnalysis.mutate(f.input)).rejects.toThrow();
    const original = db.select().from(schema.projectAiRuns).get()!;
    const repeated = await f.ownerApi.projectMemory.requestAiAnalysis.mutate({ ...f.input,
      sourceDocumentIds: [f.source.id, f.source.id] });
    expect(repeated.id).toBe(original.id);
    expect(repeated.inputHash).toBe(original.inputHash);
    expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(1);
    expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
    const provider = model(f);
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 1, failed: 0 });
    const completedState = reviewState();
    expect((await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input)).status).toBe("done");
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 0, failed: 0 });
    expect(reviewState()).toEqual(completedState);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("repairs existing run-without-job partial success when the client retries", async () => {
    const f = await fixture();
    sqlite.exec("CREATE TEMP TRIGGER pipeline_job_fault BEFORE INSERT ON background_jobs WHEN NEW.job_type='project_candidate_extract' BEGIN SELECT RAISE(ABORT, 'fixture queue unavailable'); END");
    try {
      await expect(f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input)).rejects.toThrow();
      expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(1);
      expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(0);
    } finally { sqlite.exec("DROP TRIGGER pipeline_job_fault"); }
    const persisted = db.select().from(schema.projectAiRuns).get()!;
    expect((await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input)).id).toBe(persisted.id);
    expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(1);
    const { candidate } = await generated(f);
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    assertAccepted(f, candidate.id);
  });

  it("keys requests by the newest eligible extraction and ignores older or unconfirmed versions", async () => {
    const f = await fixture();
    const original = await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    const newer = db.insert(schema.sourceDocumentExtractions).values({ sourceDocumentId: f.source.id,
      version: 2, status: "confirmed", parserType: "text", parserVersion: "pipeline-fixture", contentText: sourceText })
      .returning().get();
    const current = await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    expect(current.id).not.toBe(original.id);
    expect(current.inputHash).not.toBe(original.inputHash);
    db.update(schema.sourceDocumentExtractions).set({ contentText: "变更旧解析，不影响最新可用版本" })
      .where(and(eq(schema.sourceDocumentExtractions.sourceDocumentId, f.source.id),
        eq(schema.sourceDocumentExtractions.version, 1))).run();
    const unconfirmed = db.insert(schema.sourceDocumentExtractions).values({ sourceDocumentId: f.source.id,
      version: 3, status: "needs_review", parserType: "text", parserVersion: "pipeline-fixture", contentText: "未确认OCR" })
      .returning().get();
    expect((await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input)).id).toBe(current.id);
    db.update(schema.sourceDocumentExtractions).set({ contentText: `${sourceText}\n已确认的新信息` })
      .where(eq(schema.sourceDocumentExtractions.id, newer.id)).run();
    const changed = await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    expect(changed.id).not.toBe(current.id);
    expect(changed.inputHash).not.toBe(current.inputHash);
    expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(3);
    expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(3);
    expect(candidates()).toHaveLength(0);
    expect(db.select().from(schema.sourceDocumentExtractions).where(eq(schema.sourceDocumentExtractions.id, unconfirmed.id)).get())
      .toMatchObject({ status: "needs_review" });
  });

  it("recovers from a provider timeout through the real finite-retry queue without duplicating the result", async () => {
    const f = await fixture();
    const provider = model(f).mockRejectedValueOnce(new llm.LlmError("fixture timeout", "network", "timeout"));
    await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 0, failed: 1 });
    expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ status: "failed", errorMessage: "fixture timeout" });
    expect(extractionJob()).toMatchObject({ status: "pending", attempts: 1, maxAttempts: 3, step: "retry_waiting" });
    expect(candidates()).toHaveLength(0);
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 0, failed: 0 });
    db.update(schema.backgroundJobs).set({ availableAt: new Date(0) }).where(eq(schema.backgroundJobs.id, extractionJob().id)).run();
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(provider).toHaveBeenCalledTimes(2);
    const candidate = candidates()[0];
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    assertAccepted(f, candidate.id);
  });

  it("rolls back failed candidate persistence and can generate again through the same job", async () => {
    const f = await fixture();
    model(f);
    await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    sqlite.exec("CREATE TEMP TRIGGER pipeline_candidate_fault BEFORE INSERT ON project_ai_candidates BEGIN SELECT RAISE(ABORT, 'fixture candidate storage failure'); END");
    try {
      expect(await processJobBatch(handlers, 1)).toEqual({ processed: 0, failed: 1 });
      expect(candidates()).toHaveLength(0);
      expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ status: "failed" });
    } finally { sqlite.exec("DROP TRIGGER pipeline_candidate_fault"); }
    db.update(schema.backgroundJobs).set({ availableAt: new Date(0) }).where(eq(schema.backgroundJobs.id, extractionJob().id)).run();
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(candidates()).toHaveLength(1);
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidates()[0]));
    assertAccepted(f, candidates()[0].id);
  });

  it("stops at the configured attempt limit and reuses the failed run/job on an explicit retry", async () => {
    const f = await fixture();
    const provider = model(f).mockRejectedValue(new llm.LlmError("fixture timeout", "network", "timeout"));
    const original = await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    for (let attempt = 1; attempt <= 3; attempt++) {
      db.update(schema.backgroundJobs).set({ availableAt: new Date(0) })
        .where(eq(schema.backgroundJobs.id, extractionJob().id)).run();
      expect(await processJobBatch(handlers, 1)).toEqual({ processed: 0, failed: 1 });
      expect(extractionJob().attempts).toBe(attempt);
    }
    expect(extractionJob()).toMatchObject({ status: "failed", attempts: 3 });
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 0, failed: 0 });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(candidates()).toHaveLength(0);
    const retried = await f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input);
    // Preserve the existing response snapshot; storage is reset separately.
    expect(retried).toMatchObject({ id: original.id, status: "pending", errorMessage: "fixture timeout" });
    expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({ status: "pending", errorMessage: null });
    expect(db.select().from(schema.projectAiRuns).all()).toHaveLength(1);
    expect(extractionJob()).toMatchObject({ status: "pending", attempts: 0 });
    provider.mockResolvedValue(modelOutput(f));
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
    expect(candidates()).toHaveLength(1);
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidates()[0]));
    assertAccepted(f, candidates()[0].id);
  });

  it.each(["domain_outbox", "background_jobs"] as const)("rolls back the whole acceptance if %s insertion fails, then safely retries", async table => {
    const f = await fixture();
    const { candidate } = await generated(f);
    const before = reviewState();
    const condition = table === "background_jobs" ? " WHEN NEW.job_type='project_summary_generate'" : "";
    sqlite.exec(`CREATE TEMP TRIGGER pipeline_review_fault BEFORE INSERT ON ${table}${condition} BEGIN SELECT RAISE(ABORT, 'fixture acceptance storage failure'); END`);
    try {
      await expect(f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate))).rejects.toThrow();
      expect(reviewState()).toEqual(before);
    } finally { sqlite.exec("DROP TRIGGER pipeline_review_fault"); }
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    assertAccepted(f, candidate.id);
  });

  it("allows only one of two HTTP confirmations and rejects an old-version retry without new side effects", async () => {
    const f = await fixture();
    const { candidate } = await generated(f);
    const results = await Promise.allSettled([f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate)),
      api(f.ownerToken).projectMemory.acceptAiCandidate.mutate(reviewInput(candidate))]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const rejected = results.find(r => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ data: { code: "CONFLICT" } });
    assertAccepted(f, candidate.id);
    const before = reviewState();
    await expect(f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate)))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(reviewState()).toEqual(before);
  });

  it("keeps generated evidence immutable when a human edit cites missing or foreign-project text", async () => {
    const f = await fixture();
    const { candidate } = await generated(f);
    const before = reviewState();
    for (const patch of [{ evidenceQuote: "没有出现在合成资料中的引文" }, { sourceDocumentId: f.foreignSource.id }]) {
      await expect(f.ownerApi.projectMemory.acceptAiCandidate.mutate({ ...reviewInput(candidate),
        editedPayload: { ...candidate.payloadJson, ...patch } })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
      expect(reviewState()).toEqual(before);
    }
  });

  it("rejects anonymous, viewer, unrelated-owner and zero-confidential-grant writes before any run/job", async () => {
    const f = await fixture();
    const before = reviewState();
    for (const [client, code] of [[api(), "UNAUTHORIZED"], [f.viewerApi, "FORBIDDEN"],
      [f.outsiderApi, "NOT_FOUND"], [f.zeroGrantApi, "NOT_FOUND"]] as const) {
      await expect(client.projectMemory.requestAiAnalysis.mutate(f.input)).rejects.toMatchObject({ data: { code } });
      expect(reviewState()).toEqual(before);
    }
    await expect(f.ownerApi.projectMemory.requestAiAnalysis.mutate({ ...f.input, sourceDocumentIds: [] }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(f.ownerApi.projectMemory.requestAiAnalysis.mutate({ ...f.input, sourceDocumentIds: [f.foreignSource.id] }))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(reviewState()).toEqual(before);
    db.update(schema.sourceDocumentExtractions).set({ status: "pending" })
      .where(eq(schema.sourceDocumentExtractions.sourceDocumentId, f.source.id)).run();
    await expect(f.ownerApi.projectMemory.requestAiAnalysis.mutate(f.input))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(reviewState()).toEqual(before);
  });

  it("lets an authorized member request generation but reserves confirmation for the owner", async () => {
    const f = await fixture();
    model(f);
    const run = await f.memberApi.projectMemory.requestAiAnalysis.mutate(f.input);
    expect(run.createdBy).toBe(f.member.id);
    expect(await processJobBatch(handlers, 1)).toEqual({ processed: 1, failed: 0 });
    expect(candidates()).toHaveLength(1);
    const candidate = candidates()[0], before = reviewState();
    for (const [client, code] of [[f.memberApi, "FORBIDDEN"], [f.viewerApi, "FORBIDDEN"],
      [f.outsiderApi, "NOT_FOUND"], [f.zeroGrantApi, "NOT_FOUND"]] as const) {
      await expect(client.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate)))
        .rejects.toMatchObject({ data: { code } });
      expect(reviewState()).toEqual(before);
    }
    await f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    assertAccepted(f, candidate.id);
  });

  it("moves AI confirmation authority to the new project owner", async () => {
    const f = await fixture();
    const { candidate } = await generated(f);
    const current = await f.ownerApi.project.get.query({ projectId: f.project.id });
    await f.ownerApi.project.transferOwner.mutate({
      projectId: f.project.id,
      ownerUserId: f.member.id,
      expectedVersion: current.project.version,
    });
    await expect(f.ownerApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate)))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await f.memberApi.projectMemory.acceptAiCandidate.mutate(reviewInput(candidate));
    expect(candidates()[0]).toMatchObject({
      id: candidate.id,
      status: "accepted",
      reviewedBy: f.member.id,
    });
  });
});
