import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  it,
  expect,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import * as imageSchema from "../../db/project-risk-images-schema";
import { exportPreviewRows } from "../../domain/project/exportInventory";
import {
  exportModules,
  exportProjectFilename,
  type ProjectExportExecution,
} from "../../contracts/projectExport";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      featureProjectMemoryAi: true,
      projectMemoryAiAudience: "owners",
    },
  };
});
// Bind only the connection to a dedicated real SQLite file; HTTP, SQL and transactions stay real.
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(
    join(process.env.FDE_TEST_ROOT!, "export-inventory.sqlite")
  );
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";

const db = getDb(),
  sqlite = getSqliteClient(),
  app = createApp();
beforeAll(async () => {
  if (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .length
  )
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...schema,
    ...imageSchema,
  });
  for (const sql of await generateSQLiteMigration(empty, current))
    sqlite.exec(sql);
  sqlite.exec(readFileSync("db/bootstrap/library-repositories.sql", "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT export_inventory"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO export_inventory; RELEASE export_inventory");
});
afterAll(() => sqlite.close());

async function fixture() {
  const people = ["owner", "member", "collaborator", "outsider"].map(username =>
    db
      .insert(schema.users)
      .values({
        username,
        passwordHash: "synthetic-unused-hash",
        role: "user",
        status: "approved",
      })
      .returning()
      .get()
  );
  const [owner, member, collaborator, outsider] = people;
  const group = db
    .insert(schema.customerGroups)
    .values({ name: "Synthetic", normalizedName: "synthetic" })
    .returning()
    .get();
  const project = db
    .insert(schema.projects)
    .values({
      code: "PEOPLE",
      name: "Synthetic repositories",
      accessLevel: "restricted",
      customerGroupId: group.id,
      ownerUserId: owner.id,
    })
    .returning()
    .get();
  for (const person of [owner, member, collaborator])
    db.insert(schema.projectMembers)
      .values({
        projectId: project.id,
        userId: person.id,
        role: person.id === owner.id ? "owner" : "developer",
        createdBy: owner.id,
      })
      .run();
  async function client(userId: number) {
    const token = await issueAccessToken(userId, 0);
    return createTRPCProxyClient<AppRouter>({
      links: [
        httpBatchLink({
          url: "http://fixture.invalid/api/trpc",
          transformer: superjson,
          headers: { Authorization: `Bearer ${token}` },
          fetch: async (input, init) => {
            const response = await app.fetch(new Request(String(input), init));

            return response;
          },
        }),
      ],
    });
  }

  const api = (await client(owner.id)).libraryRepositories;
  const input = {
    projectId: project.id,
    id: null,
    operationId: randomUUID(),
    expectedVersion: 0,
    name: "Example",
    url: "https://EXAMPLE.org:443/Team/App/",
    branch: "stable",
    maintainerId: member.id,
    description: "Synthetic",
  };
  return { api, client, owner, member, outsider, project, input };
}

function addDocument(
  project: typeof schema.projects.$inferSelect,
  actor: number,
  title = "计划说明"
) {
  return db
    .insert(schema.sourceDocuments)
    .values({
      projectId: project.id,
      customerGroupId: project.customerGroupId,
      sourceType: "text",
      title,
      materialStage: "其他",
      contentText: "Synthetic original",
      occurredAt: new Date(),
      createdBy: actor,
    })
    .returning()
    .get();
}

function execution(
  projectId: number,
  snapshot: string
): ProjectExportExecution {
  return {
    projectId,
    snapshot,
    selected: exportModules.map(([key]) => key),
    format: "zip",
    history: false,
    images: true,
  };
}

it("counts active rows and registered originals in one project across members", async () => {
  const { owner, member, project, client, api, input } = await fixture();
  const projectId = project.id,
    createdBy = owner.id,
    now = new Date(),
    scope = { projectId };
  const base = { projectId, createdBy };
  db.update(schema.projects)
    .set({ background: "   ", scope: "A", acceptance: "B", objective: "C" })
    .where(eq(schema.projects.id, projectId))
    .run();
  db.insert(schema.projectTechStacks)
    .values({
      projectId,
      version: 1,
      rowsJson: JSON.stringify([
        {
          id: randomUUID(),
          item: "Database",
          selection: "SQLite",
          purpose: "",
          version: "",
        },
      ]),
    })
    .run();
  db.insert(schema.projectArchitectureCollections)
    .values({ projectId, version: 1 })
    .run();
  db.insert(schema.projectArchitectureRevisions)
    .values({
      ...base,
      version: 1,
      operationId: randomUUID(),
      requestHash: "fixture",
      createdAt: now,
      snapshot: { business: ["live"], system: [] },
    })
    .run();
  for (const key of ["live", "previous"]) {
    db.insert(schema.projectArchitectureFiles)
      .values({
        projectId,
        key,
        name: key,
        draftId: randomUUID(),
        mimeType: "image/png",
        size: 10,
        sha256: "0".repeat(64),
        storageKey: key,
        state: "published",
        uploadedBy: createdBy,
        createdAt: now,
        expiresAt: now,
      })
      .run();
  }
  for (const active of [true, false]) {
    const code = active ? "live" : "deleted",
      deletedAt = active ? null : now;
    const row = { ...base, code, title: code, deletedAt };
    db.insert(schema.projectKeyItems)
      .values({
        ...base,
        key: code,
        deletedAt,
        text: code,
        initialText: code,
        lastOperation: "create",
        updatedBy: createdBy,
      })
      .run();
    db.insert(schema.requirements).values(row).run();
    db.insert(schema.projectPlanItems)
      .values({ ...row, itemType: "task" })
      .run();
    const risk = db
      .insert(schema.projectRisks)
      .values({ ...base, code, description: code, deletedAt })
      .returning()
      .get();
    for (const state of ["active", "deleted"] as const)
      db.insert(imageSchema.projectRiskImages)
        .values({
          projectId,
          riskId: risk.id,
          key: randomUUID(),
          uploadedBy: createdBy,
          name: "fixture.png",
          mimeType: "image/png",
          size: 10,
          sha256: "a".repeat(64),
          storageKey: randomUUID(),
          state,
          leaseUntil: 0,
          createdAt: 1,
        })
        .run();
  }
  addDocument(project, createdBy);
  for (const size of [23, 77, 999]) {
    const file = addDocument(project, createdBy, String(size));
    db.update(schema.sourceDocuments)
      .set({
        storageKey: "private/" + size,
        fileSize: size,
        archivedAt: size === 999 ? now : null,
      })
      .where(eq(schema.sourceDocuments.id, file.id))
      .run();
  }
  await api.save.mutate(input);
  const writer = (await client(owner.id)).projectExport,
    reader = (await client(member.id)).projectExport;
  const a = await writer.inventory.query(scope),
    b = await reader.inventory.query(scope);
  const expected = {
    canExport: true,
    canReadRaw: true,
    fields: 3,
    keyItems: 1,
    stack: 1,
    architecture: 1,
    phases: 7,
    linkedRequirements: 1,
    requirements: 1,
    tasks: 1,
    risks: 1,
    riskImages: 1,
    sources: 3,
    materials: 2,
    bytes: 100,
    repositories: 1,
  };
  expect(a).toMatchObject(expected);
  expect(b).toMatchObject(expected);
  expect(JSON.stringify(a)).not.toMatch(
    /private|storageKey|contentText|example.org/i
  );
  const start = execution(projectId, a.snapshot);
  expect(await writer.verify.mutate(start)).toEqual({ snapshot: a.snapshot });
  await expect(reader.verify.mutate(start)).rejects.toMatchObject({
    data: { code: "CONFLICT" },
  });
  const rows = exportPreviewRows(start, a);
  expect(rows.slice(-3)).toEqual([
    { label: "资料/", count: 2 },
    { label: "架构图片/", count: 1 },
    { label: "风险图片/", count: 1 },
  ]);
  expect(
    exportPreviewRows({ ...start, images: false, selected: ["risks"] }, a)
  ).toEqual([{ label: "项目汇总.md" }, { label: "04_项目风险.md" }]);
  expect(exportPreviewRows({ ...start, format: "md" }, a)).toHaveLength(6);
  db.update(schema.projects)
    .set({ scope: "same count, changed content" })
    .where(eq(schema.projects.id, projectId))
    .run();
  await expect(writer.verify.mutate(start)).rejects.toMatchObject({
    data: { code: "CONFLICT" },
  });
});

it("refuses a removed permission, observer, or unrelated account, including an internal read-only project", async () => {
  const { owner, member, outsider, project, client } = await fixture();
  const projectId = project.id;
  const reader = (await client(member.id)).projectExport,
    other = (await client(outsider.id)).projectExport;
  const start = execution(
    projectId,
    (await reader.inventory.query({ projectId })).snapshot
  );
  const foreign = db
    .insert(schema.projects)
    .values({
      code: "OTHER",
      name: "Private",
      customerGroupId: project.customerGroupId,
      ownerUserId: owner.id,
      accessLevel: "restricted",
    })
    .returning()
    .get();
  await expect(
    reader.verify.mutate({ ...start, projectId: foreign.id })
  ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  await expect(other.inventory.query({ projectId })).rejects.toMatchObject({
    data: { code: "FORBIDDEN" },
  });
  db.update(schema.projects)
    .set({ accessLevel: "internal" })
    .where(eq(schema.projects.id, projectId))
    .run();
  await expect(other.inventory.query({ projectId })).rejects.toMatchObject({
    data: { code: "FORBIDDEN" },
  });
  db.update(schema.projectMembers)
    .set({ role: "observer" })
    .where(eq(schema.projectMembers.userId, member.id))
    .run();
  await expect(reader.verify.mutate(start)).rejects.toMatchObject({
    data: { code: "FORBIDDEN" },
  });
  db.update(schema.projectMembers)
    .set({ role: "developer", leftAt: new Date() })
    .where(eq(schema.projectMembers.userId, member.id))
    .run();
  await expect(reader.verify.mutate(start)).rejects.toMatchObject({
    data: { code: "FORBIDDEN" },
  });
});

it("rejects empty and duplicate selections, accepts history alone and fails closed on query errors", async () => {
  const { owner, project, client } = await fixture(),
    projectId = project.id;
  const reader = (await client(owner.id)).projectExport;
  const a = await reader.inventory.query({ projectId, history: true });
  const start = execution(projectId, a.snapshot);
  for (const selected of [
    [],
    ["risks", "risks"],
  ] as ProjectExportExecution["selected"][])
    await expect(
      reader.verify.mutate({ ...start, selected })
    ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
  expect(
    await reader.verify.mutate({ ...start, history: true, selected: [] })
  ).toEqual({ snapshot: start.snapshot });
  expect(() =>
    encodeURIComponent(
      exportProjectFilename({ code: "x", name: "😀".repeat(130) }, "md")
    )
  ).not.toThrow();
  db.insert(schema.projectTechStacks)
    .values({ projectId, version: 1, rowsJson: "invalid" })
    .run();
  await expect(reader.inventory.query({ projectId })).rejects.toThrow(
    /清单读取失败/
  );
});

it("resolves file and repository recycle and restore through their production lifecycle", async () => {
  const { owner, project, client, api, input } = await fixture(),
    projectId = project.id;
  const writer = await client(owner.id),
    reader = writer.projectExport;
  const file = addDocument(project, owner.id);
  const repo = await api.save.mutate(input);
  const before = await reader.inventory.query({ projectId });
  const ids = [
    {
      kind: "file" as const,
      id: String(file.id),
      expectedVersion: file.version,
    },
    { kind: "repository" as const, id: repo.id, expectedVersion: repo.version },
  ];
  const recycled = [];
  for (const id of ids) {
    const changed = await writer.libraryRecycle.change.mutate({
      ...id,
      projectId,
      action: "recycle",
      operationId: randomUUID(),
    });
    recycled.push({ ...id, expectedVersion: changed.version });
  }
  expect(await reader.inventory.query({ projectId })).toMatchObject({
    sources: 0,
    repositories: 0,
  });
  await expect(
    reader.verify.mutate(execution(projectId, before.snapshot))
  ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
  for (const id of recycled)
    await writer.libraryRecycle.change.mutate({
      ...id,
      projectId,
      action: "restore",
      operationId: randomUUID(),
    });
  expect(await reader.inventory.query({ projectId })).toMatchObject({
    sources: 1,
    repositories: 1,
  });
  await expect(
    reader.verify.mutate(execution(projectId, before.snapshot))
  ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
});
