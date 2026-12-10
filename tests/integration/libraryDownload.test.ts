import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, symlink, link } from "node:fs/promises";
import * as fs from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { CFB } from "xlsx";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";

// Only the connection is bound to a dedicated synthetic database. Auth/SQL stay real.
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "library-download.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { env } from "../../api/lib/env";
import * as reader from "../../api/core/project/readLibraryOriginal";

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
const originalRoot = env.projectFileRoot, originalWrite = env.featureProjectMemoryWrite;
let root: string;
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
}, 30_000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT library_download");
  root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "download-"));
  Object.assign(env, { projectFileRoot: root, featureProjectMemoryWrite: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env, { projectFileRoot: originalRoot, featureProjectMemoryWrite: originalWrite });
  sqlite.exec("ROLLBACK TO library_download; RELEASE library_download");
});
afterAll(() => sqlite.close());

async function fixture() {
  const people = ["download-owner", "download-member", "download-outsider"].map(username =>
    db.insert(schema.users).values({ username, passwordHash: "synthetic-unused", role: "user", status: "approved" }).returning().get());
  const [owner, member, outsider] = people;
  const group = db.insert(schema.customerGroups).values({ name: "Download fixture", normalizedName: "download-fixture" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "DOWNLOAD", name: "Synthetic download", accessLevel: "restricted", customerGroupId: group.id, ownerUserId: owner.id }).returning().get();
  for (const user of [owner, member])
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: user.id, role: "developer", createdBy: owner.id }).run();
  const tokens = await Promise.all(people.map(user => issueAccessToken(user.id, 0)));
  const headers = (index = 0) => ({ Authorization: `Bearer ${tokens[index]}` });
  const download = (id: number | string, index = 0) => app.request(`/api/project-files/${id}/download`, { headers: headers(index) });
  async function original() {
    const bytes = Buffer.from("\uFEFF  # 原始正文\r\n末尾空白  \r\n");
    const key = `${project.id}/${randomUUID()}.md`;
    await mkdir(path.join(root, String(project.id)), { recursive: true });
    await writeFile(path.join(root, key), bytes);
    const row = db.insert(schema.sourceDocuments).values({
      projectId: project.id, customerGroupId: group.id, createdBy: owner.id,
      title: "展示名称不替代原件", sourceType: "upload", occurredAt: new Date(),
      contentText: "解析结果不能替代原件", storageKey: key,
      originalFileName: "原始 资料 (修订)'号.MD", mimeType: "text/markdown",
      fileSize: bytes.length, fileSha256: createHash("sha256").update(bytes).digest("hex"),
    }).returning().get();
    return { row, bytes, target: path.join(root, key) };
  }
  return { owner, member, outsider, project, group, headers, download, original };
}

function container(names: string[], zip: boolean) {
  const cfb = CFB.utils.cfb_new();
  for (const name of names) CFB.utils.cfb_add(cfb, name, Buffer.from("fixture " + name));
  return Buffer.from(CFB.write(cfb, { type: "buffer", fileType: zip ? "zip" : "cfb" }));
}
const canvas = createCanvas(2, 2);
const formats: Record<string, Buffer> = {
  pdf: Buffer.from("%PDF-1.4\n% synthetic\n%%EOF"),
  doc: container(["WordDocument"], false), ppt: container(["PowerPoint Document"], false), xls: container(["Workbook"], false),
  docx: container(["[Content_Types].xml", "word/document.xml"], true),
  pptx: container(["[Content_Types].xml", "ppt/presentation.xml"], true),
  xlsx: container(["[Content_Types].xml", "xl/workbook.xml"], true),
  md: Buffer.from("\uFEFF  # 原文  \r\n\r\n"), txt: Buffer.from("\uFEFF  原始文本\r\n", "utf16le"),
  html: Buffer.from("<!doctype html><html><script>window.synthetic=1</script></html>"),
  png: canvas.toBuffer("image/png"), jpg: canvas.toBuffer("image/jpeg"), jpeg: canvas.toBuffer("image/jpeg"),
  webp: canvas.toBuffer("image/webp"), mp3: Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)]),
  zip: container(["../not-extracted.txt"], true),
};

it.each(Object.entries(formats))("uploads and downloads exact %s bytes as a second member", async (ext, bytes) => {
  const f = await fixture();
  const name = `中文 原件 (1)'号.${ext.toUpperCase()}`;
  const form = new FormData();
  for (const [key, value] of Object.entries({ projectId: String(f.project.id), expectedProjectVersion: "0", title: "不同展示名称", occurredAt: new Date().toISOString(), operationId: randomUUID() })) form.set(key, value);
  form.set("file", new File([new Uint8Array(bytes)], name));
  const saved = await app.request("/api/project-files/upload", { method: "POST", headers: f.headers(), body: form });
  expect(saved.status).toBe(201);
  const { item } = await saved.json();
  const response = await f.download(item.id, 1);
  expect(response.status).toBe(200);
  const received = Buffer.from(await response.arrayBuffer());
  expect(received).toEqual(bytes);
  expect(createHash("sha256").update(received).digest("hex")).toBe(item.fileSha256);
  expect(response.headers.get("x-file-sha256")).toBe(item.fileSha256);
  expect(response.headers.get("content-length")).toBe(String(bytes.length));
  expect(response.headers.get("x-file-size")).toBe(String(bytes.length));
  expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
  expect(decodeURIComponent(response.headers.get("content-disposition")!.split("UTF-8''")[1])).toBe(name);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-security-policy")).toBe("sandbox");
  expect(await fs.readdir(root)).toEqual([String(f.project.id)]);
});

it("denies anonymous, cross-project, raw-permission and revoked accounts without exposing bytes", async () => {
  const f = await fixture(); const { row } = await f.original();
  expect((await app.request(`/api/project-files/${row.id}/download`)).status).toBe(401);
  expect((await f.download(row.id, 2)).status).toBe(404);
  db.update(schema.projects).set({ accessLevel: "internal" }).where(eq(schema.projects.id, f.project.id)).run();
  expect((await f.download(row.id, 2)).status).toBe(403);
  expect((await f.download(row.id, 1)).status).toBe(200);
  db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, f.member.id)).run();
  expect((await f.download(row.id, 1)).status).toBe(403);
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.owner.id)).run();
  expect((await f.download(row.id)).status).toBe(401);
});

it.each(["membership", "account", "archive", "replacement"])("rechecks %s changes while file I/O is pending", async change => {
  const f = await fixture(); const { row } = await f.original();
  const actual = reader.readLibraryOriginal;
  vi.spyOn(reader, "readLibraryOriginal").mockImplementationOnce(async (...args) => {
    const value = await actual(...args);
    if (change === "membership") db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, f.member.id)).run();
    if (change === "account") db.update(schema.users).set({ tokenVersion: 1 }).where(eq(schema.users.id, f.member.id)).run();
    if (change === "archive") db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, row.id)).run();
    if (change === "replacement") db.update(schema.sourceDocuments).set({ storageKey: "replacement.md" }).where(eq(schema.sourceDocuments.id, row.id)).run();
    return value;
  });
  const response = await f.download(row.id, 1);
  expect(response.status).toBe(change === "account" ? 401 : change === "replacement" ? 409 : 404);
  expect(response.headers.has("content-disposition")).toBe(false);
});

it("retains legacy no-digest downloads and the missing-name fallback without using parsed text", async () => {
  const f = await fixture(); const { row, bytes } = await f.original();
  db.update(schema.sourceDocuments).set({ originalFileName: null, fileSha256: null, fileSize: null }).where(eq(schema.sourceDocuments.id, row.id)).run();
  const response = await f.download(row.id);
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  expect(response.headers.get("content-disposition")).toContain("UTF-8''download");
  for (const id of ["NaN", "0", "1.5", "9007199254740992"])
    expect((await f.download(id)).status).toBe(400);
  expect((await f.download(999999)).status).toBe(404);
  db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, row.id)).run();
  expect((await f.download(row.id)).status).toBe(404);
});

it.each(["missing", "size", "hash", "directory", "outside", "symlink", "hardlink", "read-error"])("rejects %s originals with safe errors and no attachment", async fault => {
  const f = await fixture(); const { row, bytes, target } = await f.original();
  let status = 400;
  if (fault === "missing") { db.update(schema.sourceDocuments).set({ storageKey: "missing.md" }).where(eq(schema.sourceDocuments.id, row.id)).run(); status = 404; }
  if (fault === "size") { await writeFile(target, "short"); status = 409; }
  if (fault === "hash") { await writeFile(target, Buffer.alloc(bytes.length, 65)); status = 409; }
  if (fault === "directory") db.update(schema.sourceDocuments).set({ storageKey: String(f.project.id) }).where(eq(schema.sourceDocuments.id, row.id)).run();
  if (fault === "outside") db.update(schema.sourceDocuments).set({ storageKey: "../private.md" }).where(eq(schema.sourceDocuments.id, row.id)).run();
  if (fault === "symlink") {
    await symlink(target, path.join(root, "alias.md"));
    db.update(schema.sourceDocuments).set({ storageKey: "alias.md" }).where(eq(schema.sourceDocuments.id, row.id)).run();
  }
  if (fault === "hardlink") await link(target, path.join(root, "alias.md"));
  if (fault === "read-error") {
    // An ordinary file cannot be traversed as a directory (ENOTDIR).
    db.update(schema.sourceDocuments).set({ storageKey: `${row.storageKey}/child` }).where(eq(schema.sourceDocuments.id, row.id)).run();
    status = 500;
  }
  const response = await f.download(row.id);
  expect(response.status).toBe(status);
  expect(response.headers.has("content-disposition")).toBe(false);
  const body = await response.text();
  expect(body).not.toContain(root);
  expect(body).not.toContain("private filesystem location");
  expect(body).not.toContain("解析结果");
});
