import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { afterAll, beforeAll, it, expect, vi } from "vitest";
import * as schema from "@db/schema";
import * as relations from "@db/relations";
import * as images from "../../db/project-risk-images-schema";
import { ProjectCreateSchema } from "@contracts/project";
import type { OriginalSelection, ProjectKnowledgeInput } from "@contracts/projectKnowledge";
import { reserveProjectId } from "@db/repositories/knowledge-pack/projectMaterials";
import { insertProject } from "@db/repositories/project/insertProject";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { withProjectOriginals, type OriginalPreparation } from "../../api/application/project/knowledgeOriginals";
import { applyProjectKnowledgeIn } from "../../api/application/project/projectKnowledge";
import { downloadLibraryOriginal } from "../../api/application/project/libraryDownload";
import { changeLibraryEntry } from "../../api/application/project/libraryRecycle";
import { previewLibraryPurge } from "../../api/application/project/libraryPurge";
import { getExportInventory } from "../../api/application/project/exportInventory";
import { exportProjectZip } from "../../api/application/project/exportZip";
import { readZipEntries } from "../../api/lib/minizip";
import { env } from "../../api/lib/env";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: SQLite } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new SQLite(join(process.env.FDE_TEST_ROOT!, "knowledge-originals.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true, featureProjectPlan: true,
    featureProjectMemoryWrite: true } };
});

const db = getDb(), sqlite = getSqliteClient();
const bytes = Buffer.from("合成资料，逐字节校验。\n");
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const actor = { id: 1, role: "user" };
const originalRoot = env.projectFileRoot;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(process.env.FDE_TEST_ROOT!, "knowledge-originals-"));
  Object.assign(env, { projectFileRoot: root });
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({ ...schema, ...images });
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
  for (const file of ["library-repositories.sql", "knowledge-project-attachments.sql"])
    sqlite.exec(await readFile(join("db/bootstrap", file), "utf8"));
  db.insert(schema.users).values([1, 2, 3].map(id => ({
    id, username: "synthetic" + id, passwordHash: "no-login", status: "approved",
  }))).run();
  db.insert(schema.customerGroups).values({ id: 41, name: "合成客户", normalizedName: "synthetic" }).run();
  db.insert(schema.customerMasterProfiles).values({ customerGroupId: 41, initialFollowerUserId: 1 }).run();
}, 30000);
afterAll(() => {
  Object.assign(env, { projectFileRoot: originalRoot });
  sqlite.close();
});

function fixture(existing?: { id: number; version: number }) {
  const key = { actorId: 1, reviewId: randomUUID(), requestId: randomUUID(), requestHash: hash(Buffer.from(randomUUID())) };
  const projectId = existing?.id ?? reserveProjectId(db, key, () => true);
  const ref = { sourceId: randomUUID(), version: 2, digest: hash(bytes) };
  const selection: OriginalSelection = {
    candidateKey: "F", kind: "source_document", operation: "attach", sourceRefs: [ref], value: {},
  };
  const input: ProjectKnowledgeInput = {
    requestId: key.requestId, reviewId: key.reviewId, customerGroupId: 41,
    target: existing ? { kind: "existing", ...existing } : { kind: "new", name: "合成项目" + projectId },
    sourceRefs: [ref], items: [selection], changes: {},
  };
  // Only the private draft provider is substituted. File, reservation, auth and SQL paths are real.
  const options: OriginalPreparation = {
    key, projectId, target: input.target, customerGroupId: 41, selected: [selection],
    authorizeIn: () => true,
    materials: {
      list: () => [{ ref, status: "ready", name: "交付说明.txt" }],
      original: async () => {
        expect(sqlite.inTransaction).toBe(false);
        return Buffer.from(bytes);
      },
      resolveIn: () => ({ ...ref, canArchive: true, status: "ready" }),
    },
  };
  const save = (fail = false) => withProjectOriginals(options, token => db.transaction(tx => {
    const result = applyProjectKnowledgeIn(tx, actor, input, token);
    if (fail) throw new Error("receipt failure");
    return result;
  }, { behavior: "immediate" }));
  return { input, options, ref, projectId, save };
}

const documents = (id: number) => db.select().from(schema.sourceDocuments)
  .where(eq(schema.sourceDocuments.projectId, id)).all();
const project = (id: number) => db.select().from(schema.projects).where(eq(schema.projects.id, id)).get();

it("预留期间另一连接普通建项，自增不串号；最终失败整批回滚，同号仍可复用预留", async () => {
  const f = fixture();
  expect(project(f.projectId)).toBeUndefined();
  const client = new Database(sqlite.name);
  try {
    client.pragma("foreign_keys = ON");
    const peer = drizzle(client, { schema: { ...schema, ...relations } });
    const ordinary = peer.transaction(tx => insertProject(tx, actor, ProjectCreateSchema.parse({
      id: f.projectId, customerGroupId: 41, ownerUserId: 1, name: "普通项目", businessType: "project",
    })));
    expect(ordinary.id).toBeGreaterThan(f.projectId);
  } finally {
    client.close();
  }
  await expect(f.save(true)).rejects.toThrow("receipt failure");
  expect(project(f.projectId)).toBeUndefined();
  expect(documents(f.projectId)).toHaveLength(0);
  expect(await readdir(join(root, String(f.projectId)))).toEqual([]);
  expect(reserveProjectId(db, f.options.key, () => true)).toBe(f.projectId);
  const result = await f.save();
  expect(result).toMatchObject({ projectId: f.projectId, version: 1, memoryRevision: 1 });
  expect(project(f.projectId)).toMatchObject({ ownerUserId: 1, accessLevel: "restricted", customerGroupId: 41 });
  expect(documents(f.projectId)).toMatchObject([{ id: result.itemRefs[0].id, fileSha256: hash(bytes) }]);
  await expect(f.save()).rejects.toThrow();
  expect(documents(f.projectId)).toHaveLength(1);
});

it("第二账号原件和 ZIP 一致，回收后禁止访问及彻删，恢复后可读取", async () => {
  const { projectId, itemRefs } = await fixture().save();
  const id = itemRefs[0].id;
  const member = { id: 2, role: "user" };
  const read = () => downloadLibraryOriginal(id, root, async () => member);
  await expect(read()).rejects.toThrow();
  db.insert(schema.projectMembers).values({ projectId, userId: 2, role: "developer", createdBy: 1 }).run();
  expect((await read()).bytes).toEqual(bytes);
  const { snapshot } = getExportInventory(member, projectId);
  const zip = await exportProjectZip({
    projectId, snapshot, format: "zip", selected: ["library"], history: false, images: false,
  }, member, async () => member, new AbortController().signal);
  const entries = readZipEntries(Buffer.from(await new Response(zip.stream).arrayBuffer()));
  expect(entries.find(entry => entry.name.endsWith("/交付说明.txt"))?.data).toEqual(bytes);
  const target = { projectId, kind: "file" as const, id: String(id) };
  const removed = await changeLibraryEntry(actor, { ...target, action: "recycle", operationId: randomUUID(), expectedVersion: 0 });
  await expect(read()).rejects.toThrow();
  expect(previewLibraryPurge(actor, { ...target, expectedVersion: removed.version }).effect).toBe("blocked");
  await changeLibraryEntry(actor, { ...target, action: "restore", operationId: randomUUID(), expectedVersion: removed.version });
  expect((await read()).bytes).toEqual(bytes);
  db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, 2)).run();
  await expect(read()).rejects.toThrow();
});

it("同项目不同来源同字节只存一份，复用前仍验项目版本、来源及原件", async () => {
  const f = fixture();
  const { projectId, version, itemRefs } = await f.save();
  const other = fixture({ id: projectId, version });
  expect((await other.save()).itemRefs[0].id).toBe(itemRefs[0].id);
  expect(project(projectId)?.version).toBe(version);
  expect(documents(projectId)).toHaveLength(1);
  expect(sqlite.prepare("SELECT count(*) n FROM knowledge_project_sources WHERE project_id = ?").get(projectId))
    .toEqual({ n: 2 });
  await expect(fixture({ id: projectId, version: 0 }).save()).rejects.toThrow();
  const wrong = fixture({ id: projectId, version });
  wrong.options.materials.original = async () => Buffer.from("different");
  await expect(wrong.save()).rejects.toThrow();
  const file = documents(projectId)[0];
  expect(file.storageKey?.startsWith(projectId + "/")).toBe(true);
  await writeFile(join(root, file.storageKey!), Buffer.from("模拟损坏"));
  await expect(fixture({ id: projectId, version }).save()).rejects.toThrow();
  expect(documents(projectId)).toHaveLength(1);
});

it("事务内撤权、错误预留和绕过准备均拒绝，丢响应不误删已提交原件", async () => {
  const f = fixture();
  expect(() => db.transaction(tx => applyProjectKnowledgeIn(tx, actor, f.input))).toThrow();
  const other = fixture();
  await expect(withProjectOriginals({ ...f.options, projectId: other.projectId }, () => true)).rejects.toThrow();
  await expect(withProjectOriginals(f.options, token => {
    f.options.materials.resolveIn = () => ({ ...f.ref, status: "ready", canArchive: false });
    return db.transaction(tx => applyProjectKnowledgeIn(tx, actor, f.input, token));
  })).rejects.toThrow();
  expect(project(f.projectId)).toBeUndefined();
  await expect(withProjectOriginals(other.options, token => {
    db.transaction(tx => applyProjectKnowledgeIn(tx, actor, other.input, token));
    throw new Error("response lost");
  })).rejects.toThrow("response lost");
  const saved = documents(other.projectId)[0];
  expect((await downloadLibraryOriginal(saved.id, root, async () => actor)).bytes).toEqual(bytes);
  await expect(other.save()).rejects.toThrow();
  expect(documents(other.projectId)).toHaveLength(1);
});

it("同批复用及新文件的来源和回执一起回滚，重试不删旧件也不重复建档", async () => {
  const first = await fixture().save();
  const { projectId, version } = first;
  const batch = fixture({ id: projectId, version });
  const secondBytes = Buffer.from("另一份合成资料。");
  const next = { sourceId: randomUUID(), version: 1, digest: hash(secondBytes) };
  const second: OriginalSelection = {
    candidateKey: "F2", kind: "source_document", operation: "attach", sourceRefs: [next], value: {},
  };
  batch.input.sourceRefs.push(next);
  batch.input.items.push(second);
  batch.options.selected.push(second);
  const list = batch.options.materials.list();
  batch.options.materials.list = () => [...list, { name: "附件二.txt", status: "ready", ref: next }];
  batch.options.materials.resolveIn = (_tx, ref) => ({ ...ref, status: "ready", canArchive: true });
  batch.options.materials.original = async ref => ref.sourceId === next.sourceId ? secondBytes : bytes;
  const directory = join(root, String(projectId));
  const before = await readdir(directory);
  await expect(batch.save(true)).rejects.toThrow("receipt failure");
  expect(await readdir(directory)).toEqual(before);
  expect(project(projectId)?.version).toBe(version);
  expect(documents(projectId)).toHaveLength(1);
  expect(sqlite.prepare("SELECT count(*) n FROM knowledge_project_sources WHERE project_id = ?").get(projectId))
    .toEqual({ n: 1 });
  const saved = await batch.save();
  expect(saved.version).toBe(version + 1);
  expect(saved.itemRefs[0].id).toBe(first.itemRefs[0].id);
  expect((await downloadLibraryOriginal(saved.itemRefs[1].id, root, async () => actor)).bytes).toEqual(secondBytes);
  expect(await readdir(directory)).toHaveLength(2);
  expect(documents(projectId)).toHaveLength(2);
});
