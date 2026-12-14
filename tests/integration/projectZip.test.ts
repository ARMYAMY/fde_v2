import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import * as imageSchema from "../../db/project-risk-images-schema";
import { readZipEntries } from "../../api/lib/minizip";
import { stageArchitectureImage, commitArchitecture } from "../../api/application/project/architecture";
import { uploadRiskImage } from "../../api/application/project/riskImages";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";
import { buildProjectSections, renderProjectMarkdown } from "../../api/application/project/exportMarkdown";
import { type getExportInventory, requireExportInventory } from "../../api/application/project/exportInventory";
import { exportModules, type ProjectExportSelection, type Section } from "../../contracts/projectExport";
import { exportPreviewRows } from "../../domain/project/exportInventory";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { seedExportHistory } from "../support/exportHistoryBatches";

// Only the connection is bound to a dedicated synthetic database. Auth/SQL stay real.
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "zip-export.sqlite"));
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
const originalSettings = {
  projectFileRoot: env.projectFileRoot,
  featureProjectMemoryWrite: env.featureProjectMemoryWrite,
  featureProjectMemoryAi: env.featureProjectMemoryAi,
  projectMemoryAiAudience: env.projectMemoryAiAudience,
};
let root: string;
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({ ...schema, ...imageSchema });
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
  // The repositories module is a handwritten bootstrap step outside the Drizzle snapshot.
  sqlite.exec(await fs.readFile("db/bootstrap/library-repositories.sql", "utf8"));
}, 30_000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT zip_export");
  root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "export-"));
  Object.assign(env, {
    projectFileRoot: root, featureProjectMemoryWrite: true,
    featureProjectMemoryAi: true, projectMemoryAiAudience: "owners",
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env, originalSettings);
  sqlite.exec("ROLLBACK TO zip_export; RELEASE zip_export");
});
afterAll(() => sqlite.close());

async function fixture() {
  const people = ["export-owner", "export-member", "export-outsider"].map(username =>
    db.insert(schema.users).values({ username, passwordHash: "synthetic-unused", role: "user", status: "approved" }).returning().get());
  const [owner, member] = people;
  const group = db.insert(schema.customerGroups).values({ name: "Download fixture", normalizedName: "export-fixture" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "DOWNLOAD", name: "Synthetic download", accessLevel: "restricted", customerGroupId: group.id, ownerUserId: owner.id }).returning().get();
  for (const user of [owner, member])
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: user.id, role: user.id === owner.id ? "owner" : "developer", createdBy: owner.id }).run();
  const tokens = await Promise.all(people.map(user => issueAccessToken(user.id, 0)));
  const headers = (index = 0) => ({ Authorization: `Bearer ${tokens[index]}` });
  const projectId = project.id;
  const client = (index: number) => createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson, headers: headers(index),
    fetch: async (url, init) => app.fetch(new Request(String(url), init)),
  })] });
  const inventory = (history = false, index = 0) => client(index).projectExport.inventory.query({ projectId, history });
  async function zip(selected: Section[], images = true, index = 0, snapshot?: string) {
    return app.request("/api/project-export/zip", {
      method: "POST", headers: { ...headers(index), "content-type": "application/json" },
      body: JSON.stringify({ projectId, selected, images, history: false, format: "zip",
        snapshot: snapshot ?? (await inventory()).snapshot }),
    });
  }
  async function original() {
    const bytes = Buffer.from("synthetic original\r\n");
    const key = projectId + "/" + randomUUID() + ".txt";
    await mkdir(path.join(root, String(projectId)), { recursive: true });
    const target = path.join(root, key);
    await writeFile(target, bytes);
    const row = db.insert(schema.sourceDocuments).values({
      projectId, customerGroupId: group.id, createdBy: owner.id,
      title: "项目交付", sourceType: "file", occurredAt: new Date(), contentText: "parsed text",
      storageKey: key, originalFileName: "原件.txt", fileSize: bytes.length,
      fileSha256: createHash("sha256").update(bytes).digest("hex"),
    }).returning().get();
    return { row, target, bytes };
  }
  return { projectId, owner, member, inventory, zip, original, headers };
}

async function unpack(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("cache-control")).toContain("no-store");
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(bytes.length).toBe(Number(response.headers.get("content-length")));
  const entries = readZipEntries(bytes);
  const files = new Map(entries.map(entry => [entry.name, entry.data]));
  expect(files.size).toBe(entries.length);
  return files;
}

function expectPreviewMatches(
  entries: Map<string, Buffer>,
  input: ProjectExportSelection,
  preview: ReturnType<typeof getExportInventory>
) {
  const rows = exportPreviewRows(input, preview);
  const names = [...entries.keys()];
  expect(names.filter(name => !name.includes("/"))).toEqual(
    rows.filter(row => row.count === undefined).map(row => row.label)
  );
  for (const row of rows) {
    if (row.count !== undefined)
      expect(names.filter(name => name.startsWith(row.label))).toHaveLength(row.count);
  }
  expect(names).toHaveLength(rows.reduce((total, row) => total + (row.count ?? 1), 0));
  const raw = names.filter(name => name.startsWith("资料/"));
  expect(raw.reduce((total, name) => total + entries.get(name)!.length, 0))
    .toBe(input.selected.includes("library") ? preview.bytes : 0);
}

it("exports selected chapters and only their current images under the exact referenced paths", async () => {
  const { projectId, owner, zip, original, inventory, headers } = await fixture();
  const actor = { id: owner.id, role: owner.role };
  const draftId = randomUUID(), system = randomUUID(), business = randomUUID();
  const png = createCanvas(2, 2).toBuffer("image/png");
  const file = () => new File([new Uint8Array(png)], "交付.png", { type: "image/png" });
  for (const key of [system, business])
    await stageArchitectureImage(actor, { projectId, draftId, key }, file());
  await commitArchitecture(actor, { projectId, draftId, operationId: randomUUID(),
    expectedVersion: 0, system: [system], business: [business] });
  const risk = db.insert(schema.projectRisks).values({
    projectId, code: "R-ZIP", description: "交付风险", impact: "medium",
    likelihood: "medium", ownerUserId: owner.id, createdBy: owner.id,
  }).returning().get();
  await uploadRiskImage(actor, { projectId, riskId: risk.id, key: randomUUID() }, file());
  const { bytes } = await original();
  const preview = await inventory();
  expect(preview).toMatchObject({ architecture: 2, riskImages: 1, materials: 1, bytes: bytes.length });
  const selection: ProjectExportSelection = {
    projectId, selected: exportModules.map(([key]) => key), format: "zip", images: true, history: false,
  };
  const all = await unpack(await zip(selection.selected, true, 0, preview.snapshot));
  expectPreviewMatches(all, selection, preview);
  expect(all.size).toBe(11);
  for (const [, , name] of exportModules) expect(all.has(name)).toBe(true);
  expect(all.get("资料/其他/项目交付.txt")).toEqual(bytes);
  for (const [folder, doc, count] of [["架构图片/", "01_项目概览.md", 2], ["风险图片/", "04_项目风险.md", 1]] as const) {
    const names = [...all.keys()].filter(key => key.startsWith(folder));
    expect(names).toHaveLength(count);
    for (const name of names) {
      expect(all.get(name)).toEqual(png);
      expect(all.get(doc)?.toString()).toContain(name);
    }
  }
  const withoutImages = await unpack(await zip(selection.selected, false, 0, preview.snapshot));
  expectPreviewMatches(withoutImages, { ...selection, images: false }, preview);
  expect(withoutImages.get("资料/其他/项目交付.txt")).toEqual(bytes);
  const subset = await unpack(await zip(["risks"], true, 0, preview.snapshot));
  expectPreviewMatches(subset, { ...selection, selected: ["risks"] }, preview);
  expect([...subset.keys()]).toEqual(["项目汇总.md", "04_项目风险.md", "风险图片/交付.png"]);
  const off = await unpack(await zip(["overview", "risks"], false));
  expect([...off.keys()]).toEqual(["项目汇总.md", "01_项目概览.md", "04_项目风险.md"]);
  expect(off.get("项目汇总.md")?.toString()).not.toContain("](<");
  const input = {
    projectId, selected: ["overview", "risks"] as Section[], history: false, images: false,
    format: "md" as const, snapshot: (await inventory()).snapshot,
  };
  const md = await app.request("/api/project-export/markdown", {
    method: "POST",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(md.status).toBe(200);
  expect(off.get("项目汇总.md")?.toString()).toBe(await md.text());
  const sections = buildProjectSections(requireExportInventory(actor, input), input);
  expect(off.get("项目汇总.md")?.toString()).toBe(renderProjectMarkdown(sections));
  expect(off.get("01_项目概览.md")?.toString()).toBe(sections.find(section => section.key === "overview")?.body);
  expect(off.get("04_项目风险.md")?.toString()).toBe(sections.find(section => section.key === "risks")?.body);
});

it("denies unauthorized, stale and cross-project originals and omits recycled and purged records", async () => {
  const { projectId, original, zip, inventory } = await fixture();
  const { row } = await original();
  expect([403, 404]).toContain((await zip(["library"], false, 2)).status);
  const stale = (await inventory()).snapshot;
  const change = (storageKey: string) => db.update(schema.sourceDocuments)
    .set({ storageKey }).where(eq(schema.sourceDocuments.id, row.id)).run();
  change((projectId + 1) + "/foreign.txt");
  expect((await zip(["library"])).status).toBe(409);
  change(row.storageKey!);
  db.update(schema.sourceDocuments).set({ fileSha256: null }).where(eq(schema.sourceDocuments.id, row.id)).run();
  expect((await zip(["library"])).status).toBe(409);
  db.update(schema.sourceDocuments).set({ fileSha256: row.fileSha256 }).where(eq(schema.sourceDocuments.id, row.id)).run();
  db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, row.id)).run();
  expect((await zip(["library"], false, 0, stale)).status).toBe(409);
  expect((await unpack(await zip(["library"]))).size).toBe(2);
  db.delete(schema.sourceDocuments).where(eq(schema.sourceDocuments.id, row.id)).run();
  expect((await unpack(await zip(["library"]))).size).toBe(2);
});

it("allows history-only ZIP with the shared permission and no unrelated modules", async () => {
  const { projectId, inventory, headers } = await fixture();
  const { snapshot } = await inventory(true);
  const download = () => app.request("/api/project-export/zip", {
    method: "POST", headers: { ...headers(), "content-type": "application/json" },
    body: JSON.stringify({ projectId, snapshot, format: "zip", selected: [], images: true, history: true }),
  });
  const entries = await unpack(await download());
  expect([...entries.keys()]).toEqual(["项目汇总.md", "07_AI整理历史.md"]);
  expect(entries.get("07_AI整理历史.md")?.toString()).toBe("暂无记录");
  Object.assign(env, { projectMemoryAiAudience: "admin" });
  expect((await download()).status).toBe(403);
});

it("matches both HTTP formats for two accounts, history alone, all modules and deselection", async () => {
  const { projectId, owner, member, inventory, original, headers } = await fixture();
  const { recent, earlier } = seedExportHistory(db, projectId, owner.id, member.id);
  const { bytes } = await original();
  const modules = exportModules.map(([key]) => key);
  let reference: Buffer | undefined;
  for (const index of [0, 1]) {
    for (const [selected, history] of [[[], true], [modules, true], [modules, false]] as const) {
      const preview = await inventory(history, index);
      const input: ProjectExportSelection = {
        projectId, selected: [...selected], images: false, history, format: "zip",
      };
      const send = (format: "md" | "zip") => app.request(
        format === "md" ? "/api/project-export/markdown" : "/api/project-export/zip",
        {
          method: "POST",
          headers: { ...headers(index), "Content-Type": "application/json" },
          body: JSON.stringify({ ...input, format, snapshot: preview.snapshot }),
        }
      );
      const files = await unpack(await send("zip"));
      expectPreviewMatches(files, input, preview);
      const md = await send("md");
      expect(md.status).toBe(200);
      const summary = files.get("项目汇总.md")!;
      expect(summary).toEqual(Buffer.from(await md.arrayBuffer()));
      const text = summary.toString();
      expect(text).not.toMatch(/待审核不可导出|仅供夹具核对的来源原文|内部引文|fixture-no-model/);
      if (selected.length) {
        expect(files.get("资料/其他/项目交付.txt")).toEqual(bytes);
        for (const [, title, path] of exportModules)
          expect(text).toContain("## " + title + "\n\n" + files.get(path)!.toString());
      } else {
        expect([...files.keys()]).toEqual(["项目汇总.md", "07_AI整理历史.md"]);
      }
      const chapter = files.get("07_AI整理历史.md");
      if (!history) {
        expect(chapter).toBeUndefined();
        expect(text).not.toMatch(/AI整理历史|整理批次|交付确认新版|保留旧版建议/);
        continue;
      }
      expect(chapter).toBeDefined();
      reference ??= chapter!;
      expect(chapter).toEqual(reference);
      expect(text.split("## AI整理历史\n\n").slice(1)).toEqual([chapter!.toString() + "\n"]);
      expect(chapter!.toString().match(/^### 整理批次 #\d+$/gm)).toEqual([
        "### 整理批次 #" + recent.id, "### 整理批次 #" + earlier.id,
      ]);
      expect(chapter!.toString()).toContain("前期会议（来源已归档）");
      for (const marker of ["交付确认新版", "保留旧版建议", "确认状态：已采用", "确认状态：未采用"])
        expect(chapter!.toString().split(marker)).toHaveLength(2);
    }
  }
});

it("blocks changed history during original I/O and skips history reads after deselection", async () => {
  const { projectId, owner, member, inventory, original, headers } = await fixture();
  const { accepted } = seedExportHistory(db, projectId, owner.id, member.id);
  await original();
  const send = (history: boolean, snapshot: string) => app.request("/api/project-export/zip", {
    method: "POST", headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, selected: ["library"], images: false, format: "zip", history, snapshot }),
  });
  const before = await inventory(true);
  const read = reader.readLibraryOriginal;
  vi.spyOn(reader, "readLibraryOriginal").mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    db.update(schema.projectAiCandidates).set({ reviewReason: "再次核对", version: 2 })
      .where(eq(schema.projectAiCandidates.id, accepted)).run();
    return result;
  });
  const stale = await send(true, before.snapshot);
  expect(stale.status).toBe(409);
  expect(stale.headers.has("content-disposition")).toBe(false);
  const fresh = await unpack(await send(true, (await inventory(true)).snapshot));
  expect(fresh.get("07_AI整理历史.md")?.toString()).toContain("再次核对");

  sqlite.exec("ALTER TABLE project_ai_candidates RENAME TO unavailable_candidates");
  const off = await unpack(await send(false, (await inventory(false)).snapshot));
  expect(off.has("07_AI整理历史.md")).toBe(false);
  expect(off.get("项目汇总.md")?.toString()).not.toContain("再次核对");
});

it("describes text and legacy records without fabricating original files", async () => {
  const { projectId, owner, zip } = await fixture();
  const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()!;
  for (const sourceType of ["note", "file"]) {
    db.insert(schema.sourceDocuments).values({
      sourceType, projectId, customerGroupId: project.customerGroupId, title: "登记-" + sourceType,
      createdBy: owner.id, occurredAt: new Date(), contentText: "never-export-parsed-content",
    }).run();
  }
  const entries = await unpack(await zip(["library"]));
  expect(entries.size).toBe(2);
  const chapter = entries.get("05_资料库.md")!.toString();
  expect(chapter).toContain("纯文本记录");
  expect(chapter).toContain("缺少原件");
  expect(chapter).not.toContain("never-export-parsed-content");
});

it.each(["missing", "corrupt", "revoked", "recycled"])("withholds the entire package on %s", async fault => {
  const { owner, original, zip } = await fixture();
  const { row, target, bytes } = await original();
  if (fault === "missing") await fs.unlink(target);
  else if (fault === "corrupt") await writeFile(target, Buffer.alloc(bytes.length));
  else {
    const read = reader.readLibraryOriginal;
    vi.spyOn(reader, "readLibraryOriginal").mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      if (fault === "revoked")
        db.update(schema.users).set({ tokenVersion: 1 }).where(eq(schema.users.id, owner.id)).run();
      else db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, row.id)).run();
      return result;
    });
  }
  const response = await zip(["library"]);
  expect(response.status).toBe(fault === "revoked" ? 401 : fault === "corrupt" ? 409 : 404);
  expect(response.headers.has("content-disposition")).toBe(false);
  expect(await response.text()).not.toContain(root);
  expect(db.select().from(schema.auditLogs).all().map(log => log.action)).toContain("project.export_zip.failed");
});
