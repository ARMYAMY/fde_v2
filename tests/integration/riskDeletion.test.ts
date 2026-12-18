import { searchProjectMemory } from "../../api/services/projectMemorySearch";
import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  expect,
  it,
  vi,
} from "vitest";
const riskDeletionFixture = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const runId = randomUUID(),
    root = path.resolve(".local/test-runs", runId);
  for (const dir of [root, path.join(root, "files"), path.join(root, "tmp")])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(root, "run.json"),
    JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }),
    { flag: "wx" }
  );
  fs.writeFileSync(
    path.join(root, "test.env"),
    "# FDE fixture environment only",
    { flag: "wx" }
  );
  const next = {
    FDE_TEST_RUN_ID: runId,
    FDE_TEST_ROOT: root,
    DATABASE_PATH: path.join(root, "fixture.sqlite"),
    PROJECT_FILE_ROOT: path.join(root, "files"),
    DOTENV_CONFIG_PATH: path.join(root, "test.env"),
    TEMP: path.join(root, "tmp"),
    TMP: path.join(root, "tmp"),
    TMPDIR: path.join(root, "tmp"),
  };
  const previous = Object.fromEntries(
    Object.keys(next).map(key => [key, process.env[key]])
  );
  Object.assign(process.env, next);
  const { assertTestEnvironment } = await import("../support/environment");
  assertTestEnvironment(process.env, process.cwd());
  return { previous };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectMemoryAi: true, projectMemoryAiAudience: "owners" } };
});
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import * as imageSchema from "../../db/project-risk-images-schema";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { createApp } from "../../api/app";
import { issueAccessToken } from "../../api/services/authToken";
import * as storage from "../../api/core/projectArchitectureFiles";
import { riskImageTransaction } from "../../db/repositories/project/riskImagesRepository";
import { createReviewEntities } from "../../db/repositories/project-ai/reviewEntities";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";

const app = createApp(), db = getDb(), sqlite = getSqliteClient();
const canvas = createCanvas(2, 2);
canvas.getContext("2d").fillRect(0, 0, 2, 2);
const png = canvas.toBuffer("image/png");
const { projectRiskImages: images, projectRiskImageFiles: files } = imageSchema;
let tokens: string[];
const root = "/api/project-risk-images/1/1";
async function request(url: string, method = "GET", user = 1, body?: FormData) {
  return app.request(url, { method, headers: user ? { Authorization: `Bearer ${tokens[user - 1]}` } : {}, body });
}
async function upload(key = randomUUID(), user = 1, bytes: Uint8Array = png, name = "sample.png", type = "image/png") {
  const form = new FormData(); form.set("key", key);
  form.set("file", new File([new Uint8Array(bytes)], name, { type }));
  return { key, response: await request(root + "/uploads", "POST", user, form) };
}
const image = (key: string, user = 3) => request(root + "/images/" + key, "GET", user);
const rows = () => db.select().from(images).all();
const riskClient = (user: number, loseResponse = false) => createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
  url: "http://fixture.invalid/api/trpc", transformer: superjson,
  headers: { Authorization: `Bearer ${tokens[user - 1]}` },
  fetch: async (input, init) => {
    const response = await app.fetch(new Request(String(input), init));
    if (loseResponse) throw Error("Synthetic response lost after commit");
    return response;
  },
})] });
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length) throw Error("New owned fixture required");
  for (const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),
    await generateSQLiteDrizzleJson({ ...schema, ...imageSchema }))) sqlite.exec(sql);
}, 30000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT risk_deletion_fixture");
  for (let id = 1; id <= 5; id++) db.insert(schema.users).values({ id, username: `risk-images-${id}`,
    role: "user", status: "approved", passwordHash: "fixture-only" }).run();
  db.insert(schema.customerGroups).values({ id: 1, name: "Synthetic risk image customer", normalizedName: "risk-images" }).run();
  for (let id = 1; id <= 2; id++) db.insert(schema.projects).values({ id, code: `RI-${id}`, name: `Risk image ${id}`,
    customerGroupId: 1, ownerUserId: 1, accessLevel: "restricted" }).run();
  for (const [userId, role] of [[1, "owner"], [2, "developer"], [3, "observer"], [5, "developer"]] as const)
    db.insert(schema.projectMembers).values({ projectId: 1, userId, role, createdBy: 1 }).run();
  for (let id = 1; id <= 2; id++) db.insert(schema.projectRisks).values({ id, projectId: id, code: `R-${id}`,
    description: "Synthetic risk", impact: "medium", likelihood: "medium", ownerUserId: 2, createdBy: 1 }).run();
  tokens = await Promise.all([1, 2, 3, 4, 5].map(id => issueAccessToken(id, 0)));
});
afterEach(() => { vi.restoreAllMocks(); sqlite.exec("ROLLBACK TO risk_deletion_fixture; RELEASE risk_deletion_fixture"); });
afterAll(() => {
  sqlite.close();
  for (const [key, value] of Object.entries(riskDeletionFixture.previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});


const currentRisk = () => db.select().from(schema.projectRisks).where(eq(schema.projectRisks.id, 1)).get()!;
const target = { projectId: 1, riskId: 1 };
const removal = async (user = 1) => ({ ...target,
  ...(await riskClient(user).projectRisk.deletionPreview.query(target)), operationId: randomUUID() });
const snapshot = () => ({ risk: currentRisk(),
  people: db.select().from(schema.projectRiskCollaborators).all(), images: rows(),
  fileIntents: db.select().from(files).all(),
  events: db.select().from(schema.projectEvents).all(), audits: db.select().from(schema.auditLogs).all(),
  outbox: db.select().from(schema.domainOutbox).all(), projects: db.select().from(schema.projects).all() });

it("previews without mutating; deletes one risk while retaining history, people and unrelated objects", async () => {
  db.insert(schema.projectRiskCollaborators).values({ projectId: 1, riskId: 1, userId: 5, createdBy: 1 }).run();
  const other = db.insert(schema.projectRisks).values({ projectId: 1, code: "R-OTHER", description: "Keep", createdBy: 1 }).returning().get();
  const requirement = db.insert(schema.requirements).values({ projectId: 1, code: "REQ-KEEP", title: "Keep requirement", createdBy: 1 }).returning().get();
  const task = db.insert(schema.projectPlanItems).values({ projectId: 1, code: "TASK-KEEP", title: "Keep task", itemType: "task", createdBy: 1 }).returning().get();
  const uploaded = await upload(randomUUID(), 2);
  expect(uploaded.response.status).toBe(200);
  const before = snapshot();
  const input = await removal();
  expect(input).toMatchObject({ code: "R-1", description: "Synthetic risk", peopleCount: 2, imageCount: 1 });
  expect(snapshot()).toEqual(before); // Cancel is simply no mutation.
  const deleted = await riskClient(1).projectRisk.delete.mutate(input);
  expect(deleted).toMatchObject({ status: "deleted", cleanupPending: false });
  expect(currentRisk()).toMatchObject({ description: "Synthetic risk", ownerUserId: 2, status: "open", deletedBy: 1, version: input.expectedVersion + 1 });
  expect(currentRisk().deletedAt).toBeInstanceOf(Date);
  expect(snapshot().people).toEqual(before.people);
  expect(rows()[0].state).toBe("deleted");
  expect(rows()[0].clearedAt).not.toBeNull();
  expect((await image(uploaded.key)).status).toBe(404);
  const list = await riskClient(3).projectRisk.list.query({ projectId: 1 });
  expect(list.map(row => row.id)).toEqual([other.id]);
  expect((await riskClient(3).projectRisk.people.query({ projectId: 1 })).risks.map(row => row.riskId)).toEqual([other.id]);
  expect(db.select().from(schema.requirements).where(eq(schema.requirements.id, requirement.id)).get()).toEqual(requirement);
  expect(db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, task.id)).get()).toEqual(task);
  expect(db.select().from(schema.projectRisks).where(eq(schema.projectRisks.id, 2)).get()?.deletedAt).toBeNull();
  expect(snapshot().events.filter(event => event.actionType === "risk.deleted")).toHaveLength(1);
});

it("rejects nonmanager owners, readers, outsiders, cross-project IDs and revoked accounts", async () => {
  for (const user of [2, 3, 4, 5]) {
    const before = snapshot();
    await expect(riskClient(user).projectRisk.delete.mutate({ ...target, expectedVersion: 0, operationId: randomUUID() }))
      .rejects.toBeDefined();
    expect(snapshot()).toEqual(before);
  }
  await expect(riskClient(1).projectRisk.delete.mutate({ projectId: 2, riskId: 1, expectedVersion: 0, operationId: randomUUID() })).rejects.toBeDefined();
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, 1)).run();
  await expect(riskClient(1).projectRisk.delete.mutate({ ...target, expectedVersion: 0, operationId: randomUUID() })).rejects.toBeDefined();
  expect(currentRisk().deletedAt).toBeNull();
});

it.each(["content", "people", "upload", "image-delete", "recover"])("rejects an old confirmation after %s changes", async kind => {
  let key: string | undefined;
  if (kind === "image-delete" || kind === "recover") {
    key = (await upload()).key;
    if (kind === "recover") riskImageTransaction(store => store.update(rows()[0].id, { state: "uploading", leaseUntil: 0 }));
  }
  const input = await removal();
  if (kind === "content") await riskClient(2).projectRisk.update.mutate({ riskId: 1, expectedVersion: input.expectedVersion, description: "Changed" });
  if (kind === "people") await riskClient(1).projectRisk.assignPeople.mutate({ riskId: 1, expectedVersion: input.expectedVersion, ownerUserId: 2, collaboratorIds: [5] });
  if (kind === "upload") expect((await upload()).response.status).toBe(200);
  if (kind === "image-delete") expect((await request(root + "/images/" + key, "DELETE")).status).toBe(200);
  if (kind === "recover") expect((await request(root + "/operations/" + key + "/recover", "POST")).status).toBe(200);
  const before = snapshot();
  await expect(riskClient(1).projectRisk.delete.mutate(input)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
  expect(snapshot()).toEqual(before);
});

it("rolls back parent, image retirement, audit, event and outbox after a real SQL failure", async () => {
  await upload();
  const input = await removal(), before = snapshot();
  sqlite.exec("CREATE TEMP TRIGGER fail_risk_deletion BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'synthetic outbox failure'); END");
  await expect(riskClient(1).projectRisk.delete.mutate(input)).rejects.toBeDefined();
  expect(snapshot()).toEqual(before);
  expect((await image(rows()[0].key)).status).toBe(200);
});

it("replays a lost successful deletion without duplicate audit or broader scope, then rejects revoked replay", async () => {
  await upload();
  const input = await removal();
  await expect(riskClient(1, true).projectRisk.delete.mutate(input)).rejects.toThrow();
  const committed = snapshot();
  expect(await riskClient(1).projectRisk.delete.mutate(input)).toMatchObject({ status: "alreadyDeleted" });
  expect(snapshot()).toEqual(committed);
  await expect(riskClient(1).projectRisk.delete.mutate({ ...input, riskId: 2 })).rejects.toBeDefined();
  await expect(riskClient(1).projectRisk.delete.mutate({ ...input, expectedVersion: input.expectedVersion + 1 })).rejects.toMatchObject({ data: { code: "CONFLICT" } });
  expect(await riskClient(3).projectRisk.list.query({ projectId: 1 })).toEqual([]);
  const overview = await riskClient(3).project.getOverview.query({ projectId: 1 });
  expect(overview.counts.openRisks).toBe(0);
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, 1)).run();
  await expect(riskClient(1).projectRisk.delete.mutate(input)).rejects.toBeDefined();
});

it("keeps deletion committed when unlink fails and exposes a durable manage-only retry", async () => {
  const uploaded = await upload();
  const file = rows()[0];
  vi.spyOn(storage, "removeStagedArchitectureImage").mockRejectedValue(Error("Synthetic storage unavailable"));
  const input = await removal();
  expect(await riskClient(1).projectRisk.delete.mutate(input)).toMatchObject({ cleanupPending: true, pendingImages: 1 });
  const committed = currentRisk();
  expect((await image(uploaded.key)).status).toBe(404);
  expect(await riskClient(1).projectRisk.deletionCleanup.query({ projectId: 1 })).toHaveLength(1);
  await expect(riskClient(2).projectRisk.retryDeletionCleanup.mutate(target)).rejects.toBeDefined();
  vi.restoreAllMocks();
  expect(await riskClient(1).projectRisk.retryDeletionCleanup.mutate(target)).toMatchObject({ cleanupPending: false });
  expect(currentRisk()).toEqual(committed);
  expect(fs.existsSync(path.join(process.env.PROJECT_FILE_ROOT!, file.storageKey))).toBe(false);
  expect(await riskClient(1).projectRisk.deletionCleanup.query({ projectId: 1 })).toEqual([]);
});

it("rejects every old write/read entry after deletion including AI owner changes", async () => {
  const { key } = await upload();
  await riskClient(1).projectRisk.delete.mutate(await removal());
  const before = snapshot(), version = currentRisk().version;
  await expect(riskClient(1).projectRisk.update.mutate({ riskId: 1, expectedVersion: version, description: "Resurrect" })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  await expect(riskClient(1).projectRisk.update.mutate({ riskId: 1, expectedVersion: version, ownerUserId: 1 })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  await expect(riskClient(1).projectRisk.assignPeople.mutate({ riskId: 1, expectedVersion: version, ownerUserId: 1, collaboratorIds: [] })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  await expect(riskClient(1).projectRisk.changeStatus.mutate({ riskId: 1, expectedVersion: version, status: "closed", note: "No resurrection" })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  for (const [url, method] of [[root, "GET"], [root + "/operations/" + key, "GET"],
    [root + "/images/" + key, "DELETE"], [root + "/operations/" + key + "/recover", "POST"],
    [root + "/operations/" + key + "/cleanup", "POST"]]) expect((await request(url, method)).status).toBe(404);
  expect((await upload()).response.status).toBe(404);
  expect(snapshot()).toEqual(before);
});


it("retains AI history with a deleted marker and blocks stale AI updates", async () => {
  const source = db.insert(schema.sourceDocuments).values({ projectId: 1, customerGroupId: 1,
    sourceType: "manual", title: "Synthetic history", occurredAt: new Date(), createdBy: 1 }).returning().get();
  const run = db.insert(schema.projectAiRuns).values({ projectId: 1, sourceScopeJson: [source.id], model: "fixture",
    promptVersion: "fixture", inputHash: "risk-deletion-history", status: "succeeded", createdBy: 1 }).returning().get();
  const candidate = db.insert(schema.projectAiCandidates).values({ projectId: 1, aiRunId: run.id,
    candidateType: "risk", status: "accepted", sourceDocumentId: source.id, payloadJson: { description: "Synthetic risk" },
    evidenceQuote: "Synthetic evidence", evidenceLocatorJson: {}, dedupeKey: "risk-deletion-history",
    acceptedEntityType: "risk", acceptedEntityId: 1, reviewedBy: 1 }).returning().get();
  await riskClient(1).projectRisk.delete.mutate(await removal());
  const history = await riskClient(1).projectMemory.aiReviewQueue.query({ projectId: 1, view: "processed", scope: "all" });
  expect(history.items.find(row => row.id === candidate.id)).toMatchObject({ status: "accepted", acceptedTargetDeleted: true,
    payloadJson: { description: "Synthetic risk" } });
  expect(db.select().from(schema.projectAiCandidates).where(eq(schema.projectAiCandidates.id, candidate.id)).get()).toEqual(candidate);
  const timeline = await riskClient(3).projectMemory.timeline.query({ projectId: 1 });
  expect(timeline.items.some(row => row.title.includes("关联风险已删除"))).toBe(true);
  const before = snapshot();
  expect(() => db.transaction(tx => createReviewEntities(tx, 1).updateRisk(1, {
    description: "Resurrect", likelihood: "medium", mitigation: null, impact: null, ownerUserId: 2, sourceDocumentId: null,
  }))).toThrow("风险不存在或已删除");
  expect(snapshot()).toEqual(before);
});

it("fences an in-flight upload when its risk is deleted and retains retryable file intents", async () => {
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const hold = new Promise<void>(resolve => { resume = resolve; });
  const write = storage.storePrivateProjectImage;
  vi.spyOn(storage, "storePrivateProjectImage").mockImplementation(async (...args) => {
    entered(); await hold; return write(...args);
  });
  const pending = upload();
  await started;
  const input = await removal();
  expect(await riskClient(1).projectRisk.delete.mutate(input)).toMatchObject({ cleanupPending: true });
  const tombstone = currentRisk();
  resume();
  expect((await pending).response.status).toBe(404);
  expect(currentRisk()).toEqual(tombstone);
  expect(rows()[0].state).toBe("deleted");
  expect(await riskClient(1).projectRisk.retryDeletionCleanup.mutate(target)).toMatchObject({ cleanupPending: false });
  expect((await image(rows()[0].key)).status).toBe(404);
});

it("replays the same image operation without changing risk version, and races two deletion operations once", async () => {
  const key = randomUUID(); await upload(key);
  const afterUpload = currentRisk(); await upload(key);
  expect(currentRisk()).toEqual(afterUpload);
  const input = await removal();
  const results = await Promise.allSettled([riskClient(1).projectRisk.delete.mutate(input),
    riskClient(1).projectRisk.delete.mutate({ ...input, operationId: randomUUID() })]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(snapshot().events.filter(event => event.actionType === "risk.deleted")).toHaveLength(1);
});

it("runs edit, people, images, close, reopen and delete with consistent statistics and owner permissions", async () => {
  const manager = riskClient(1);
  await riskClient(2).projectRisk.update.mutate({ riskId: 1, expectedVersion: currentRisk().version, description: "Edited risk" });
  await manager.projectRisk.assignPeople.mutate({ riskId: 1, expectedVersion: currentRisk().version, ownerUserId: 5, collaboratorIds: [2] });
  expect((await upload(randomUUID(), 2)).response.status).toBe(403);
  expect((await upload(randomUUID(), 5)).response.status).toBe(200);
  await manager.projectRisk.changeStatus.mutate({ riskId: 1, expectedVersion: currentRisk().version, status: "closed", note: "Mitigated" });
  expect((await riskClient(3).projectRisk.list.query({ projectId: 1 }))[0].status).toBe("closed");
  expect((await riskClient(3).project.getOverview.query({ projectId: 1 })).counts.openRisks).toBe(0);
  await manager.projectRisk.changeStatus.mutate({ riskId: 1, expectedVersion: currentRisk().version, status: "open" });
  expect((await riskClient(3).project.getOverview.query({ projectId: 1 })).counts.openRisks).toBe(1);
  await manager.projectRisk.delete.mutate(await removal());
  expect((await riskClient(3).projectRisk.people.query({ projectId: 1 })).risks).toEqual([]);
  expect((await riskClient(3).project.getOverview.query({ projectId: 1 })).counts.openRisks).toBe(0);
});


it("filters a stale risk search index in both full-text and short-query paths", async () => {
  sqlite.exec(`CREATE TABLE project_memory_search_chunks(id INTEGER PRIMARY KEY, project_id INTEGER,
    source_type TEXT, source_id INTEGER, title TEXT, content TEXT, raw_only INTEGER, updated_at INTEGER);
    CREATE VIRTUAL TABLE project_memory_search_fts USING fts5(title,content,tokenize='trigram');
    INSERT INTO project_memory_search_chunks VALUES(1,1,'risk',1,'Risk token','Synthetic risktoken',0,1);
    INSERT INTO project_memory_search_fts(rowid,title,content) VALUES(1,'Risk token','Synthetic risktoken');`);
  expect(searchProjectMemory(1, "risktoken", 10, false)).toHaveLength(1);
  expect(searchProjectMemory(1, "ri", 10, false)).toHaveLength(1);
  await riskClient(1).projectRisk.delete.mutate(await removal());
  expect(searchProjectMemory(1, "risktoken", 10, false)).toEqual([]);
  expect(searchProjectMemory(1, "ri", 10, false)).toEqual([]);
  expect(sqlite.prepare("SELECT COUNT(*) AS count FROM project_memory_search_chunks").get()).toEqual({ count: 1 });
});


it.each(["current", "prior-intent"])("persists a failed re-cleanup of a late %s file across refresh", async kind => {
  await upload();
  await riskClient(1).projectRisk.delete.mutate(await removal());
  const row = rows()[0], tombstone = currentRisk();
  const key = kind === "current" ? row.storageKey : `risk-images/1/${randomUUID()}.png`;
  if (kind === "prior-intent") riskImageTransaction(store => {
    store.trackFile({ ...row, storageKey: key });
    store.markFile(key, Date.now());
  });
  expect(await riskClient(1).projectRisk.deletionCleanup.query({ projectId: 1 })).toEqual([]);
  // A stale process wrote an already acknowledged file after cleanup completed.
  await storage.storePrivateProjectImage(key, new Uint8Array(png));
  const filename = path.join(process.env.PROJECT_FILE_ROOT!, key);
  expect(fs.existsSync(filename)).toBe(true);
  const remove = storage.removeStagedArchitectureImage;
  vi.spyOn(storage, "removeStagedArchitectureImage").mockImplementation(async storageKey => {
    if (storageKey === key) throw Error("Synthetic unlink unavailable");
    return remove(storageKey);
  });
  expect(await riskClient(1).projectRisk.retryDeletionCleanup.mutate(target)).toMatchObject({ cleanupPending: true });
  expect(await riskClient(1).projectRisk.deletionCleanup.query({ projectId: 1 })).toHaveLength(1);
  expect(db.select().from(files).where(eq(files.storageKey, key)).get()?.clearedAt).toBeNull();
  expect(riskImageTransaction(store => store.usage(1))).toBe(row.size);
  expect(currentRisk()).toEqual(tombstone);
  expect((await image(row.key)).status).toBe(404);
  vi.restoreAllMocks();
  expect(await riskClient(1).projectRisk.retryDeletionCleanup.mutate(target)).toMatchObject({ cleanupPending: false });
  expect(await riskClient(1).projectRisk.deletionCleanup.query({ projectId: 1 })).toEqual([]);
  expect(fs.existsSync(filename)).toBe(false);
  expect(riskImageTransaction(store => store.usage(1))).toBe(0);
  expect(currentRisk()).toEqual(tombstone);
});
