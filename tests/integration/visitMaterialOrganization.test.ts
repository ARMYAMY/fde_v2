import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { VisitSummarySchema } from "@contracts/visitAnalysis";
import * as schema from "@db/schema";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "visit-material-organization.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, visitAiAnalysisEnabled: true } };
});

vi.mock("../../api/services/analysisWorker", () => ({ enqueueAnalysis: vi.fn() }));

import { appRouter } from "../../api/router";
import * as llm from "../../api/lib/llm";
import * as aiResources from "../../api/services/aiResources";
import * as aiServiceConfig from "../../api/services/aiServiceConfig";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { runVisitAnalysis } from "../../api/services/analysisService";
import { claimAnalysisTask } from "../../api/services/analysisTaskStore";
import { MAX_TASK_ATTEMPTS } from "../../api/services/analysisTaskLifecycle";
import { enqueueAnalysis } from "../../api/services/analysisWorker";

const sqlite = getSqliteClient();
const db = getDb();
const olderText = "登记原稿：客户同意提供一期验收清单。";
const newerText = "修订版本：本次增加设备联调测试。";

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(Object.fromEntries(
    Object.entries(schema).filter(([name]) => name !== "evidenceLinks")
  ));
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT visit_material_organization"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(enqueueAnalysis).mockClear();
  sqlite.exec("ROLLBACK TO visit_material_organization; RELEASE visit_material_organization");
});
afterAll(() => sqlite.close());

function addActor(username: string) {
  const user = db.insert(schema.users).values({
    username, status: "approved", passwordHash: "fixture-not-used-for-login",
  }).returning().get();
  return appRouter.createCaller({
    user: { id: user.id, username, role: user.role, displayName: null },
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

async function fixture() {
  const owner = addActor("material-owner");
  const observer = addActor("material-observer");
  const outsider = addActor("outside-customer");
  const saved = await owner.customer.saveVisitMaterials({
    submissionId: "c6abdf01-b664-43b4-922b-2b85d828d057",
    newCustomerName: "合成客户",
    content: olderText,
    fileName: "原纪要.txt",
    participants: "参会人员甲",
    visitPurpose: "对齐验收",
  });
  const foreign = await outsider.customer.saveVisitMaterials({
    submissionId: "d5cb01ea-1ff9-4db4-b807-e43c419b640b",
    newCustomerName: "另一合成客户",
    content: "另一客户正文",
  });
  sqlite.prepare(`INSERT INTO customer_visit_materials
    (visit_id, version, content, file_name, participants, request_hash)
    VALUES (?, 2, ?, ?, ?, ?)`).run(saved.visitId, newerText, "修订纪要.txt", "参会人员乙", "fixture-v2");
  const viewerId = db.select({ id: schema.users.id }).from(schema.users)
    .where(eq(schema.users.username, "material-observer")).get()!.id;
  db.insert(schema.groupRoleAssignments).values({
    customerGroupId: saved.customerGroupId, userId: viewerId, role: "observer", updatedBy: viewerId,
  }).run();
  const visit = { visitId: saved.visitId, customerGroupId: saved.customerGroupId };
  return { owner, observer, outsider, visit, first: { ...visit, version: 1 }, second: { ...visit, version: 2 }, foreign };
}

function modelResult(text: string) {
  return VisitSummarySchema.parse({
    customerSnapshot: text,
    newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对",
    commitments: { byUs: [], byCustomer: [{
      content: text,
      evidence: { quote: text },
      dueDate: null,
      suggestedRole: "sales",
      suggestedPriority: "normal",
      suggestionReason: "合成纪要",
      existingItemId: null,
    }] },
  });
}

async function run(taskId: number) {
  expect(await claimAnalysisTask(taskId)).toMatchObject({ id: taskId, status: "running" });
  await runVisitAnalysis(taskId);
}

describe("registered visit material organization", () => {
  it("opens the recorded versions without enqueuing a model and guards the full customer and visit tuple", async () => {
    const { owner, observer, outsider, visit, first, second, foreign } = await fixture();
    const model = vi.spyOn(llm, "chatJson");
    expect(await owner.visitAnalysis.listMaterialBatches(visit)).toEqual({
      canOrganize: true,
      batches: [
        { version: 1, fileName: "原纪要.txt", status: "pending" },
        { version: 2, fileName: "修订纪要.txt", status: "pending" },
      ],
    });
    expect(await owner.visitAnalysis.getMaterialBatch(first)).toMatchObject({ content: olderText, participants: "参会人员甲" });
    expect(await owner.visitAnalysis.getMaterialBatch(second)).toMatchObject({ content: newerText, participants: "参会人员乙" });
    expect(await observer.visitAnalysis.getMaterialBatch(first)).toMatchObject({ canOrganize: false, canReview: false });
    await expect(observer.visitAnalysis.organizeMaterialBatch(first)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(outsider.visitAnalysis.getMaterialBatch(first)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(owner.visitAnalysis.getMaterialBatch({ ...first, visitId: foreign.visitId }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(owner.visitAnalysis.organizeMaterialBatch({ ...first, version: 3 }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(enqueueAnalysis).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    expect(db.select().from(schema.analysisTasks).all()).toEqual([]);
  });

  it("preserves a managed database fingerprint when the run schema is missing", async () => {
    const { owner, first } = await fixture();
    sqlite.exec("CREATE TABLE fde_bootstrap_state (id INTEGER PRIMARY KEY)");
    await expect(owner.visitAnalysis.organizeMaterialBatch(first)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_visit_material_runs'").get()).toBeUndefined();
    expect(db.select().from(schema.analysisTasks).all()).toEqual([]);
    expect(enqueueAnalysis).not.toHaveBeenCalled();
  });

  it("checks the initiating actor again before a persisted task can call the model", async () => {
    const { owner, first } = await fixture();
    const { taskId } = await owner.visitAnalysis.organizeMaterialBatch(first);
    db.update(schema.users).set({ status: "disabled" })
      .where(eq(schema.users.username, "material-owner")).run();
    const model = vi.spyOn(llm, "chatJson");
    await run(taskId);
    expect(model).not.toHaveBeenCalled();
    expect(db.select().from(schema.analysisTasks).where(eq(schema.analysisTasks.id, taskId)).get())
      .toMatchObject({ status: "failed", resultId: null });
    expect(db.select().from(schema.visitSummaries).all()).toEqual([]);
  });

  it("keeps an active batch running when delayed startup recovery scans the queue", async () => {
    const { owner, first } = await fixture();
    const { taskId } = await owner.visitAnalysis.organizeMaterialBatch(first);
    const worker = await vi.importActual<typeof import("../../api/services/analysisWorker")>(
      "../../api/services/analysisWorker"
    );
    vi.spyOn(aiResources, "aiHasCapacity").mockReturnValue(true);
    vi.spyOn(aiServiceConfig, "aiWorkPaused").mockReturnValue(false);
    const result = modelResult(olderText);
    let finishModel!: (value: typeof result) => void;
    const response = new Promise<typeof result>(resolve => { finishModel = resolve; });
    const model = vi.spyOn(llm, "chatJson").mockReturnValueOnce(response);

    worker.enqueueAnalysis(taskId);
    try {
      await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1));
      expect(await worker.recoverPendingTasks()).toEqual({ queued: 0, failed: 0 });
      expect(await owner.visitAnalysis.getMaterialBatch(first)).toMatchObject({ status: "organizing" });
      expect(db.select().from(schema.analysisTasks).where(eq(schema.analysisTasks.id, taskId)).get())
        .toMatchObject({ status: "running", retryCount: 0 });
    } finally {
      finishModel(result);
    }
    await vi.waitFor(async () => {
      expect(await owner.visitAnalysis.getMaterialBatch(first)).toMatchObject({ status: "done" });
    });
    expect(model).toHaveBeenCalledTimes(1);
  });

  it("retries a parse failure on the same task, resumes the older version, and opens the matching review", async () => {
    const { owner, outsider, visit, first, second } = await fixture();
    const taskA = await owner.visitAnalysis.organizeMaterialBatch(first);
    expect(await owner.visitAnalysis.organizeMaterialBatch(first)).toEqual(taskA);
    expect(await owner.visitAnalysis.getMaterialBatch(first)).toMatchObject({ status: "organizing" });

    const model = vi.spyOn(llm, "chatJson")
      .mockRejectedValueOnce(new SyntaxError("模糊的模型响应"))
      .mockResolvedValueOnce(modelResult(olderText))
      .mockResolvedValueOnce(modelResult(newerText));
    db.update(schema.analysisTasks).set({ retryCount: MAX_TASK_ATTEMPTS - 1 })
      .where(eq(schema.analysisTasks.id, taskA.taskId)).run();
    await run(taskA.taskId);
    expect(await owner.visitAnalysis.getMaterialBatch(first)).toMatchObject({ status: "failed", content: olderText });
    expect(await owner.visitAnalysis.organizeMaterialBatch(first)).toEqual(taskA);
    await run(taskA.taskId);

    const taskB = await owner.visitAnalysis.organizeMaterialBatch(second);
    await run(taskB.taskId);
    expect(model).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(model.mock.calls[1]?.[0])).toContain(olderText);
    expect(JSON.stringify(model.mock.calls[1]?.[0])).not.toContain(newerText);
    expect(JSON.stringify(model.mock.calls[2]?.[0])).toContain(newerText);

    const firstBatch = await owner.visitAnalysis.getMaterialBatch(first);
    const secondBatch = await owner.visitAnalysis.getMaterialBatch(second);
    expect(firstBatch).toMatchObject({ status: "done", resultId: expect.any(Number) });
    expect(secondBatch.resultId).not.toBe(firstBatch.resultId);
    expect(await owner.visitAnalysis.latest({ customerId: visit.visitId, summaryId: firstBatch.resultId! }))
      .toMatchObject({ found: true, summary: { customerSnapshot: olderText } });
    const inbox = await owner.candidate.inbox({ sourceVisitId: visit.visitId, sourceSummaryId: firstBatch.resultId! });
    expect(inbox.items.map(item => item.evidenceQuote)).toEqual([olderText]);
    await expect(outsider.visitAnalysis.latest({ customerId: visit.visitId, summaryId: firstBatch.resultId! }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(owner.visitAnalysis.organizeMaterialBatch(first)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.select().from(schema.customers).all()).toHaveLength(2);
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(2);
    expect(db.select().from(schema.visitSummaries).all()).toHaveLength(2);
  });
});
