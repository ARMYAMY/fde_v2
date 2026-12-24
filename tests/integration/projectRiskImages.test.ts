import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  expect,
  it,
  vi,
} from "vitest";
const riskImageFixture = await vi.hoisted(async () => {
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
import { riskImageLimits } from "@contracts/projectRiskImages";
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
const riskClient = (user: number) => createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
  url: "http://fixture.invalid/api/trpc", transformer: superjson,
  headers: { Authorization: `Bearer ${tokens[user - 1]}` },
  fetch: async (input, init) => app.fetch(new Request(String(input), init)),
})] });
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length) throw Error("New owned fixture required");
  for (const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),
    await generateSQLiteDrizzleJson({ ...schema, ...imageSchema }))) sqlite.exec(sql);
}, 30000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT risk_images_fixture");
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
afterEach(() => { vi.restoreAllMocks(); sqlite.exec("ROLLBACK TO risk_images_fixture; RELEASE risk_images_fixture"); });
afterAll(() => {
  sqlite.close();
  for (const [key, value] of Object.entries(riskImageFixture.previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

it("persists private images for a second account, enforcing project/risk access on every request", async () => {
  const { key, response } = await upload(randomUUID(), 2);
  expect(response.status).toBe(200);
  expect((await image(key)).status).toBe(200);
  expect(Buffer.from(await (await image(key)).arrayBuffer())).toEqual(png);
  expect((await image(key)).headers.get("cache-control")).toBe("private, no-store");
  expect((await request(root, "GET", 3)).status).toBe(200);
  expect((await image(key, 4)).status).toBe(404);
  expect((await image(key, 0)).status).toBe(401);
  expect((await request(`/api/project-risk-images/2/1/images/${key}`)).status).toBe(404);
  expect((await request(`/api/project-risk-images/1/2/images/${key}`)).status).toBe(404);
  expect((await upload(randomUUID(), 5)).response.status).toBe(403);
  expect((await upload(randomUUID(), 3)).response.status).toBe(403);
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, 3)).run();
  expect((await image(key, 3)).status).not.toBe(200);
});

it("preserves images across description and personnel edits and rechecks the former owner's write access", async () => {
  const original = await upload(randomUUID(), 2);
  expect(original.response.status).toBe(200);
  await riskClient(2).projectRisk.update.mutate({ riskId: 1, expectedVersion: 2, description: "联合验收已编辑描述" });
  await riskClient(1).projectRisk.assignPeople.mutate({ riskId: 1, expectedVersion: 3, ownerUserId: 5, collaboratorIds: [2] });
  expect((await image(original.key, 2)).status).toBe(200);
  expect((await upload(randomUUID(), 2)).response.status).toBe(403);
  expect((await request(`${root}/images/${original.key}`, "DELETE", 2)).status).toBe(403);
  expect(Buffer.from(await (await image(original.key, 5)).arrayBuffer())).toEqual(png);
  const next = await upload(randomUUID(), 5);
  expect(next.response.status).toBe(200);
  expect((await request(`${root}/images/${next.key}`, "DELETE", 5)).status).toBe(200);
  expect((await image(next.key, 5)).status).toBe(404);
  expect(Buffer.from(await (await image(original.key, 5)).arrayBuffer())).toEqual(png);
  expect((await riskClient(5).projectRisk.list.query({ projectId: 1 }))[0])
    .toMatchObject({ description: "联合验收已编辑描述", ownerUserId: 5 });
  expect((await riskClient(5).projectRisk.people.query({ projectId: 1 })).risks[0].collaborators.map(person => person.userId)).toEqual([2]);
});

it("keeps private images usable on an unassigned risk after the project owner is disabled", async () => {
  const original = await upload(randomUUID(), 2);
  expect(original.response.status).toBe(200);
  db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, 4)).run();
  const admin = riskClient(4);
  await admin.userAdmin.disable.mutate({ id: 1 });
  const detail = await admin.project.get.query({ projectId: 1 });
  expect(detail.members.some(person => person.userId === 1)).toBe(true);
  expect(detail.members.some(person => person.userId === 4)).toBe(false);
  const defaults = await admin.projectRisk.createDefaults.query({ projectId: 1 });
  expect(defaults).toEqual({ ownerUserId: null, expectedProjectVersion: detail.project.version });
  const risk = await admin.projectRisk.create.mutate({ projectId: 1, ...defaults,
    description: "停用项目负责人后的未分配风险" });
  expect(risk.ownerUserId).toBeNull();
  const newRoot = `/api/project-risk-images/1/${risk.id}`;
  const key = randomUUID(), form = new FormData();
  form.set("key", key); form.set("file", new File([new Uint8Array(png)], "unassigned.png", { type: "image/png" }));
  expect((await request(`${newRoot}/uploads`, "POST", 4, form)).status).toBe(200);
  const url = `${newRoot}/images/${key}`;
  expect(Buffer.from(await (await request(url, "GET", 2)).arrayBuffer())).toEqual(png);
  expect((await request(url, "GET", 1)).status).toBe(401);
  expect((await request(url, "DELETE", 2)).status).toBe(403);
  expect((await request(url, "DELETE", 4)).status).toBe(200);
  expect((await request(url, "GET", 2)).status).toBe(404);
  expect(Buffer.from(await (await image(original.key, 2)).arrayBuffer())).toEqual(png);
});

it("rejects mismatched MIME, corruption, fake signatures, oversized images and active slot overflow", async () => {
  for (const [bytes, name, type] of [[png, "bad.svg", "image/svg+xml"], [png, "bad.jpg", "image/jpeg"],
    [png.subarray(0, 30), "truncated.png", "image/png"], [Buffer.from([137,80,78,71,13,10,26,10]), "fake.png", "image/png"],
    [Buffer.alloc(riskImageLimits.fileBytes + 1), "large.png", "image/png"]] as const)
    expect((await upload(randomUUID(), 1, bytes, name, type)).response.status).toBe(400);
  const corrupt = Buffer.from(png); corrupt.fill(0, 45, Math.min(55, corrupt.length - 12));
  expect((await upload(randomUUID(), 1, corrupt)).response.status).toBe(400);
  expect(rows()).toHaveLength(0);
  for (let i = 0; i < 10; i++) expect((await upload()).response.status).toBe(200);
  expect((await upload()).response.status).toBe(400);
  expect(rows().filter(row => row.state === "active")).toHaveLength(10);
});

it("reserves project capacity before file writes", async () => {
  await upload();
  db.update(images).set({ size: riskImageLimits.projectBytes }).run();
  expect((await upload()).response.status).toBe(400);
  expect(rows()).toHaveLength(1);
});

it("reconciles a dropped successful response, concurrent repeats and mismatched operation reuse", async () => {
  const key = randomUUID();
  await upload(key); // Deliberately discard the successful adapter response.
  const operation = await request(root + "/operations/" + key);
  expect((await operation.json()).state).toBe("active");
  expect((await upload(key)).response.status).toBe(200);
  expect(rows()).toHaveLength(1);
  expect(db.select().from(files).all()).toHaveLength(1);
  expect((await upload(key, 1, png, "different.png")).response.status).toBe(409);
  const next = randomUUID();
  const responses = await Promise.all([upload(next), upload(next)]);
  expect(responses.some(x => x.response.status === 200)).toBe(true);
  expect(rows().filter(row => row.key === next)).toHaveLength(1);
});

it("cleans a partial disk write and retries the failed image under its original key", async () => {
  const write = storage.storePrivateProjectImage;
  vi.spyOn(storage, "storePrivateProjectImage").mockImplementationOnce(async (storageKey, bytes) => {
    await write(storageKey, bytes.slice(0, 8));
    throw Error("synthetic ENOSPC");
  });
  const { key, response } = await upload();
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: "synthetic ENOSPC" });
  const partial = rows()[0];
  expect(partial.state).toBe("failed");
  expect(fs.existsSync(path.join(process.env.PROJECT_FILE_ROOT!, partial.storageKey))).toBe(false);
  expect(await (await request(root + "/operations/" + key)).json()).toMatchObject({ state: "failed", image: { key } });
  expect((await image(key)).status).toBe(404);
  expect((await upload(key)).response.status).toBe(200);
  expect(rows()).toMatchObject([{ id: partial.id, key, state: "active" }]);
  expect(Buffer.from(await (await image(key)).arrayBuffer())).toEqual(png);
});

it("rolls back failed association commits, compensates files, and retains retry intent if unlink fails", async () => {
  sqlite.exec("CREATE TRIGGER image_audit_failure BEFORE INSERT ON audit_logs WHEN NEW.action='image_upload' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;");
  const unlink = vi.spyOn(storage, "removeStagedArchitectureImage").mockRejectedValue(Error("synthetic unlink failure"));
  const { key, response } = await upload();
  expect(response.status).toBe(400);
  expect(rows()[0].state).toBe("failed");
  expect(rows()[0].clearedAt).toBeNull();
  expect((await image(key)).status).toBe(404);
  sqlite.exec("DROP TRIGGER image_audit_failure"); unlink.mockRestore();
  expect((await upload(key)).response.status).toBe(200);
  expect(rows()).toHaveLength(1);
  expect(db.select().from(files).all()).toHaveLength(2);
});

it("keeps success from a partial batch and retries only the failed file", async () => {
  const first = await upload();
  const second = await upload(randomUUID(), 1, Buffer.from("broken"));
  expect(first.response.status).toBe(200); expect(second.response.status).toBe(400);
  expect((await upload(second.key)).response.status).toBe(200);
  expect(rows()).toHaveLength(2);
});

function riskImageState() {
  return {
    images: rows(), files: db.select().from(files).all(),
    risk: db.select().from(schema.projectRisks).where(eq(schema.projectRisks.id, 1)).get(),
    audit: db.select().from(schema.auditLogs).all(),
  };
}

it("rejects a stale abandon both during and after a same-key retry without touching the image", async () => {
  const write = storage.storePrivateProjectImage;
  const key = randomUUID();
  const abandon = () => request(root + "/operations/" + key + "/abandon", "POST");
  let duringRetry: number | undefined;
  vi.spyOn(storage, "storePrivateProjectImage")
    .mockRejectedValueOnce(Error("synthetic write failure"))
    .mockImplementationOnce(async (storageKey, bytes) => {
      duringRetry = (await abandon()).status;
      return write(storageKey, bytes);
    });
  expect((await upload(key)).response.status).toBe(400);
  expect((await (await request(root)).json()).pending).toMatchObject([{ state: "failed", image: { key } }]);
  expect((await upload(key)).response.status).toBe(200);
  expect(duringRetry).toBe(409);
  const saved = riskImageState();
  expect(saved.images).toMatchObject([{ key, state: "active" }]);
  const unlink = vi.spyOn(storage, "removeStagedArchitectureImage");
  expect((await abandon()).status).toBe(409);
  expect(unlink).not.toHaveBeenCalled();
  expect(riskImageState()).toEqual(saved);
  expect(Buffer.from(await (await image(key, 3)).arrayBuffer())).toEqual(png);
});

it("abandons only an authorized failed upload, rolling back audit errors and accepting repeated confirmation", async () => {
  vi.spyOn(storage, "storePrivateProjectImage").mockRejectedValueOnce(Error("synthetic write failure"));
  const { key, response } = await upload();
  expect(response.status).toBe(400);
  const url = root + "/operations/" + key + "/abandon";
  const failed = riskImageState();
  expect(failed.images).toMatchObject([{ key, state: "failed" }]);
  expect((await request(url, "POST", 0)).status).toBe(401);
  expect((await request(url, "POST", 5)).status).toBe(403);
  expect((await request(`/api/project-risk-images/2/1/operations/${key}/abandon`, "POST")).status).toBe(404);
  expect((await request(root + "/images/" + key, "DELETE")).status).toBe(409);
  sqlite.exec("CREATE TRIGGER abandon_audit_failure BEFORE INSERT ON audit_logs WHEN NEW.action='image_delete' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;");
  expect((await request(url, "POST")).status).toBe(400);
  sqlite.exec("DROP TRIGGER abandon_audit_failure");
  expect(riskImageState()).toEqual(failed);

  expect(await (await request(url, "POST")).json()).toMatchObject({ state: "deleted", image: { key }, cleanupPending: false });
  const retired = riskImageState();
  expect(retired.audit.filter(entry => entry.action === "image_delete"))
    .toMatchObject([{ beforeJson: { key, state: "failed" } }]);
  expect((await request(url, "POST")).status).toBe(200);
  expect(riskImageState()).toEqual(retired);
  expect(await (await request(root)).json()).toEqual({ images: [], pending: [] });
  expect((await upload(key)).response.status).toBe(409);
});

it("deletion checks authority, reports pending physical cleanup and cannot resurrect a tombstone", async () => {
  const { key } = await upload();
  expect((await request(root + "/images/" + key, "DELETE", 5)).status).toBe(403);
  sqlite.exec("CREATE TRIGGER image_delete_failure BEFORE INSERT ON audit_logs WHEN NEW.action='image_delete' BEGIN SELECT RAISE(ABORT,'synthetic delete failure'); END;");
  expect((await request(root + "/images/" + key, "DELETE")).status).toBe(400);
  expect((await image(key)).status).toBe(200);
  sqlite.exec("DROP TRIGGER image_delete_failure");
  const unlink = vi.spyOn(storage, "removeStagedArchitectureImage").mockRejectedValue(Error("synthetic locked file"));
  expect(await (await request(root + "/images/" + key, "DELETE")).json()).toMatchObject({ state: "deleted", cleanupPending: true });
  expect((await image(key)).status).toBe(404);
  unlink.mockRestore();
  expect(await (await request(root + "/operations/" + key + "/cleanup", "POST")).json()).toMatchObject({ cleanupPending: false });
  expect((await upload(key)).response.status).toBe(409);
});

it("recovers persisted expired upload intents after interruption and denies future risk-deletion links", async () => {
  const { key } = await upload();
  db.update(images).set({ state: "uploading", leaseUntil: 0 }).run();
  expect(await (await request(root + "/operations/" + key + "/recover", "POST")).json()).toMatchObject({ state: "active" });
  expect(rows()).toHaveLength(1);
  riskImageTransaction(store => store.retire(1));
  expect((await image(key)).status).toBe(404);
  expect((await request(root + "/operations/" + key + "/cleanup", "POST")).status).toBe(200);
});

it("rejects a tampered file and cross-site mutations", async () => {
  const { key } = await upload();
  fs.writeFileSync(path.join(process.env.PROJECT_FILE_ROOT!, rows()[0].storageKey), "tampered");
  expect((await image(key)).status).toBe(400);
  expect((await app.request(root + "/images/" + key, { method: "DELETE", headers: {
    Authorization: `Bearer ${tokens[0]}`, Origin: "https://external.invalid" } })).status).toBe(403);
});
it.each([['image/jpeg', 'sample.jpg'], ['image/webp', 'sample.webp']] as const)("accepts fully decoded %s images", async (type, name) => {
  const bytes = type === 'image/jpeg' ? canvas.toBuffer('image/jpeg') : canvas.toBuffer('image/webp');
  const { key, response } = await upload(randomUUID(), 1, bytes, name, type);
  expect(response.status).toBe(200);
  expect((await image(key)).headers.get('content-type')).toBe(type);
});

it("rechecks ownership after filesystem writes and compensates when authority changed", async () => {
  const actual = storage.storePrivateProjectImage;
  vi.spyOn(storage, 'storePrivateProjectImage').mockImplementationOnce(async (key, bytes) => {
    await actual(key, bytes);
    db.update(schema.projectRisks).set({ ownerUserId: 5 }).where(eq(schema.projectRisks.id, 1)).run();
    return key;
  });
  const { key, response } = await upload(randomUUID(), 2);
  expect(response.status).toBe(403);
  expect(rows()[0].state).toBe('failed');
  expect((await image(key)).status).toBe(404);
  expect(db.select().from(files).all()[0].clearedAt).not.toBeNull();
});

it("an earlier cleanup does not remove a concurrent retry's newly published file", async () => {
  sqlite.exec("CREATE TRIGGER hold_image_failure BEFORE INSERT ON audit_logs WHEN NEW.action='image_upload' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  const first = await upload();
  sqlite.exec('DROP TRIGGER hold_image_failure');
  const actual = storage.removeStagedArchitectureImage;
  let release!: () => void, reached!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { reached = resolve; });
  vi.spyOn(storage, 'removeStagedArchitectureImage').mockImplementationOnce(async key => {
    reached(); await pause; return actual(key);
  });
  const older = request(root + '/operations/' + first.key + '/cleanup', 'POST');
  await started;
  expect((await upload(first.key)).response.status).toBe(200);
  release(); await older;
  expect((await image(first.key)).status).toBe(200);
  expect(rows()[0].state).toBe('active');
});
