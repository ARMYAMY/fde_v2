import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { libraryTotalLimit } from "../../contracts/libraryUpload";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(
    join(process.env.FDE_TEST_ROOT!, "library-purge.sqlite")
  );
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import { env } from "../../api/lib/env";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import * as cleaner from "../../api/core/project/cleanLibraryOriginal";
import { createOrFindProjectOrganizeRun } from "../../db/repositories/project-ai/organizeRepository";

const db = getDb(),
  sqlite = getSqliteClient(),
  app = createApp();
const originalEnv = {
  projectFileRoot: env.projectFileRoot,
  featureProjectMemoryWrite: env.featureProjectMemoryWrite,
  featureProjectGithubSync: env.featureProjectGithubSync,
};
beforeAll(async () => {
  if (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .length
  )
    throw Error("Expected a new isolated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current))
    sqlite.exec(sql);
  sqlite.exec(await readFile("db/bootstrap/library-repositories.sql", "utf8"));
  sqlite.exec(await readFile("db/bootstrap/knowledge-project-attachments.sql", "utf8"));
}, 30_000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT library_purge");
  Object.assign(env, {
    projectFileRoot: await mkdtemp(
      path.join(process.env.FDE_TEST_ROOT!, "purge-")
    ),
    featureProjectMemoryWrite: true,
    featureProjectGithubSync: true,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env, originalEnv);
  sqlite.exec("ROLLBACK TO library_purge; RELEASE library_purge");
});
afterAll(() => sqlite.close());

const documentBytes = "a synthetic original\r\n";
function addUser(username: string, role = "user") {
  return db
    .insert(schema.users)
    .values({
      username,
      passwordHash: "synthetic-unused",
      role,
      status: "approved",
    })
    .returning()
    .get();
}
async function fixture() {
  const owner = addUser("owner"),
    member = addUser("member"),
    outsider = addUser("outsider");
  const admin = addUser("admin", "admin");
  const group = db
    .insert(schema.customerGroups)
    .values({ name: "Synthetic", normalizedName: "synthetic" })
    .returning()
    .get();
  function newProject(code: string, ownerUserId = owner.id) {
    return db
      .insert(schema.projects)
      .values({
        code,
        name: code,
        accessLevel: "restricted",
        customerGroupId: group.id,
        ownerUserId,
      })
      .returning()
      .get();
  }
  const project = newProject("PURGE"),
    scope = { projectId: project.id };
  for (const user of [owner, member])
    db.insert(schema.projectMembers)
      .values({
        ...scope,
        userId: user.id,
        role: user === owner ? "owner" : "developer",
        createdBy: owner.id,
      })
      .run();
  async function client(userId: number, loseResponse = false) {
    const token = await issueAccessToken(userId, 0);
    return createTRPCProxyClient<AppRouter>({
      links: [
        httpBatchLink({
          url: "http://fixture.invalid/api/trpc",
          transformer: superjson,
          headers: { Authorization: `Bearer ${token}` },
          async fetch(url, init) {
            const res = await app.fetch(new Request(String(url), init));
            if (loseResponse)
              throw Error("synthetic lost response after processing");
            return res;
          },
        }),
      ],
    });
  }
  const writer = await client(owner.id),
    reader = await client(member.id);
  async function upload(content = documentBytes, title = "资料") {
    const version = db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, project.id))
      .get()!.version;
    const form = new FormData();
    form.set("projectId", String(project.id));
    form.set("expectedProjectVersion", String(version));
    form.set("title", title);
    form.set("operationId", randomUUID());
    form.set("occurredAt", new Date().toISOString());
    form.set("file", new File([content], title + ".txt"));
    return app.request("/api/project-files/upload", {
      method: "POST",
      body: form,
      headers: {
        Authorization: `Bearer ${await issueAccessToken(owner.id, 0)}`,
      },
    });
  }
  async function original() {
    const res = await upload();
    expect(res.status).toBe(201);
    const { item } = await res.json();
    const file = db
      .select()
      .from(schema.sourceDocuments)
      .where(eq(schema.sourceDocuments.id, item.id))
      .get()!;
    return { file, target: path.join(env.projectFileRoot, file.storageKey!) };
  }
  async function download(fileId: number) {
    return app.request(`/api/project-files/${fileId}/download`, {
      headers: {
        Authorization: `Bearer ${await issueAccessToken(member.id, 0)}`,
      },
    });
  }
  async function recycle(
    id: string,
    version: number,
    kind: "file" | "repository" = "file"
  ) {
    const result = await writer.libraryRecycle.change.mutate({
      ...scope,
      kind,
      id,
      expectedVersion: version,
      action: "recycle",
      operationId: randomUUID(),
    });
    return { ...scope, id, kind, expectedVersion: result.version };
  }
  return {
    owner,
    member,
    outsider,
    admin,
    scope,
    project,
    group,
    newProject,
    writer,
    reader,
    client,
    upload,
    original,
    download,
    recycle,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Target = Awaited<ReturnType<Fixture["recycle"]>>;
async function confirm(f: Fixture, target: Target) {
  const preview = await f.writer.libraryRecycle.purgePreview.query(target);
  return {
    ...target,
    confirmationToken: preview.confirmationToken,
    operationId: randomUUID(),
  };
}

it("uploads and downloads original bytes, restores the same identity, then purges and replays a lost response exactly once", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  expect(await (await f.download(file.id)).text()).toBe(documentBytes);
  const first = await f.recycle(String(file.id), file.version);
  expect((await f.download(file.id)).status).toBe(404);
  const restored = await f.reader.libraryRecycle.change.mutate({
    ...first,
    action: "restore",
    operationId: randomUUID(),
  });
  expect(await (await f.download(file.id)).text()).toBe(documentBytes);
  const recycled = await f.recycle(first.id, restored.version);
  const input = await confirm(f, recycled);
  const lost = await f.client(f.owner.id, true);
  await expect(lost.libraryRecycle.purge.mutate(input)).rejects.toThrow();
  const projectAfter = db.select().from(schema.projects).get()!;
  expect(await f.writer.libraryRecycle.purge.mutate(input)).toMatchObject({
    kind: "file",
    id: first.id,
    cleanup: "cleaned",
  });
  expect(db.select().from(schema.projects).get()!.version).toBe(
    projectAfter.version
  );
  expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([]);
  expect(
    (await f.reader.projectMemory.listSources.query(f.scope)).counts.total
  ).toBe(0);
  expect((await f.download(file.id)).status).toBe(404);
  await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
  // The source list may already have been read before the purge committed.
  await expect(
    createOrFindProjectOrganizeRun({
      ...f.scope,
      sourceScopeJson: [file.id],
      model: "synthetic",
      promptVersion: "fixture",
      inputHash: "selection-read-before-purge",
      baseMemoryRevision: 0,
      createdBy: f.owner.id,
    })
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(db.select().from(schema.projectAiRuns).all()).toEqual([]);
  expect((await f.upload()).status).toBe(201);
});

it("checks manage permission, project, recycle event and actual state again at confirmation", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  const id = String(file.id),
    obj = {
      ...f.scope,
      kind: "file" as const,
      id,
      expectedVersion: file.version,
    };
  db.update(schema.sourceDocuments)
    .set({ archivedAt: new Date() })
    .where(eq(schema.sourceDocuments.id, file.id))
    .run();
  await expect(
    f.writer.libraryRecycle.purgePreview.query(obj)
  ).rejects.toThrow();
  db.update(schema.sourceDocuments)
    .set({ archivedAt: null })
    .where(eq(schema.sourceDocuments.id, file.id))
    .run();
  const recycled = await f.recycle(id, file.version);
  const input = await confirm(f, recycled);
  await expect(
    f.reader.libraryRecycle.purgePreview.query(recycled)
  ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  await expect(
    f.reader.libraryRecycle.purge.mutate(input)
  ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  const stranger = await f.client(f.outsider.id);
  await expect(stranger.libraryRecycle.purge.mutate(input)).rejects.toThrow();
  await expect(
    f.writer.libraryRecycle.purge.mutate({
      ...input,
      projectId: f.newProject("OTHER").id,
    })
  ).rejects.toThrow();
  const admin = await f.client(f.admin.id);
  expect((await admin.libraryRecycle.purgePreview.query(recycled)).effect).toBe(
    "clean-original"
  );
  // A different account restored the record while the manager's confirmation was open.
  await f.reader.libraryRecycle.change.mutate({
    ...recycled,
    action: "restore",
    operationId: randomUUID(),
  });
  await expect(f.writer.libraryRecycle.purge.mutate(input)).rejects.toThrow();
  expect(await readFile(target, "utf8")).toBe(documentBytes);
  expect((await f.download(file.id)).status).toBe(200);
});

it.each(["ai run", "evidence", "replacement"] as const)(
  "blocks the old confirmation and preserves recoverability after a new %s reference",
  async kind => {
    const f = await fixture(),
      { file, target } = await f.original(),
      recycled = await f.recycle(String(file.id), file.version);
    const input = await confirm(f, recycled);
    if (kind === "ai run") {
      db.insert(schema.projectAiRuns)
        .values({
          ...f.scope,
          sourceScopeJson: [file.id],
          status: "completed",
          model: "synthetic",
          promptVersion: "1",
          inputHash: "synthetic-hash",
          baseMemoryRevision: 0,
          createdBy: f.owner.id,
        })
        .run();
    } else if (kind === "evidence") {
      db.insert(schema.evidenceLinks)
        .values({
          ...f.scope,
          entityType: "risk",
          entityId: 1,
          sourceDocumentId: file.id,
          createdBy: f.owner.id,
        })
        .run();
    } else {
      db.insert(schema.sourceDocuments)
        .values({
          ...f.scope,
          customerGroupId: f.group.id,
          sourceType: "text",
          title: "新版本",
          occurredAt: new Date(),
          replacesSourceDocumentId: file.id,
          createdBy: f.owner.id,
        })
        .run();
    }
    expect(
      (await f.writer.libraryRecycle.purgePreview.query(recycled)).effect
    ).toBe("blocked");
    await expect(f.writer.libraryRecycle.purge.mutate(input)).rejects.toThrow();
    expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([
      expect.objectContaining({ id: recycled.id }),
    ]);
    await f.reader.libraryRecycle.change.mutate({
      ...recycled,
      action: "restore",
      operationId: randomUUID(),
    });
    expect(await readFile(target, "utf8")).toBe(documentBytes);
  }
);

it("preserves physical bytes used by a different project and rechecks sharing when confirming", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  const recycled = await f.recycle(String(file.id), file.version),
    stale = await confirm(f, recycled);
  const second = f.newProject("SECOND", f.outsider.id);
  const shared = db
    .insert(schema.sourceDocuments)
    .values({
      projectId: second.id,
      customerGroupId: f.group.id,
      sourceType: "file",
      title: "Other project's copy",
      originalFileName: "shared.txt",
      storageKey: file.storageKey,
      fileSha256: file.fileSha256,
      fileSize: file.fileSize,
      mimeType: file.mimeType,
      createdBy: f.outsider.id,
      occurredAt: new Date(),
    })
    .returning()
    .get();
  await expect(f.writer.libraryRecycle.purge.mutate(stale)).rejects.toThrow();
  const preview = await f.writer.libraryRecycle.purgePreview.query(recycled);
  expect(preview.effect).toBe("keep-shared");
  expect(
    await f.writer.libraryRecycle.purge.mutate({
      ...recycled,
      confirmationToken: preview.confirmationToken,
      operationId: randomUUID(),
    })
  ).toMatchObject({ id: recycled.id, cleanup: "retained" });
  expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([]);
  expect(await readFile(target, "utf8")).toBe(documentBytes);
  expect(
    db
      .select()
      .from(schema.sourceDocuments)
      .where(eq(schema.sourceDocuments.id, shared.id))
      .get()
  ).toEqual(shared);
});

it("rolls back business state, keeps the original and writes no audit or cleanup if the purge transaction fails", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  const recycled = await f.recycle(String(file.id), file.version),
    input = await confirm(f, recycled);
  const snapshot = () => [
    db.select().from(schema.sourceDocuments).all(),
    db.select().from(schema.projects).all(),
    db.select().from(schema.projectEvents).all(),
    db.select().from(schema.auditLogs).all(),
    db.select().from(schema.domainOutbox).all(),
  ];
  const before = snapshot();
  sqlite.exec(
    "CREATE TEMP TRIGGER reject_purge BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END"
  );
  await expect(f.writer.libraryRecycle.purge.mutate(input)).rejects.toThrow();
  expect(snapshot()).toEqual(before);
  expect(await readFile(target, "utf8")).toBe(documentBytes);
  expect(await f.writer.libraryRecycle.purgePending.query(f.scope)).toEqual([]);
  sqlite.exec("DROP TRIGGER reject_purge");
  expect((await f.writer.libraryRecycle.purge.mutate(input)).cleanup).toBe(
    "cleaned"
  );
});

it("persists a recoverable cleanup receipt after I/O failure, counts pending bytes, and releases them after a fresh client retries", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  const recycled = await f.recycle(String(file.id), file.version),
    input = await confirm(f, recycled);
  // A near-capacity synthetic ledger row exercises the normal upload quota without allocating a huge file.
  db.insert(schema.sourceDocuments)
    .values({
      ...f.scope,
      customerGroupId: f.group.id,
      sourceType: "file",
      title: "quota fixture",
      storageKey: `${f.scope.projectId}/${randomUUID()}.txt`,
      fileSize: libraryTotalLimit - file.fileSize!,
      createdBy: f.owner.id,
      occurredAt: new Date(),
    })
    .run();
  const failure = vi
    .spyOn(cleaner, "cleanLibraryOriginal")
    .mockRejectedValueOnce(Error("synthetic I/O error"));
  const pending = await f.writer.libraryRecycle.purge.mutate(input);
  expect(pending).toMatchObject({
    id: recycled.id,
    operationId: input.operationId,
    cleanup: "pending",
    lastAttemptFailed: true,
  });
  expect(await readFile(target, "utf8")).toBe(documentBytes);
  expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([]);
  const timeline = await f.reader.projectMemory.timeline.query(f.scope);
  const publicReceipt = timeline.items.find(
    row => row.actionType === "library.purged"
  );
  expect(publicReceipt?.summary).toContain("原文件清理失败");
  const exposed = JSON.stringify(publicReceipt);
  expect(exposed).not.toContain(file.storageKey!);
  expect(exposed).not.toContain(input.confirmationToken);
  for (const field of [
    "storageKey",
    "confirmationToken",
    "lease",
    "original",
  ]) {
    expect(exposed).not.toContain(JSON.stringify(field) + ":");
  }
  expect((await f.upload("xyz", "新资料")).status).toBe(413);
  failure.mockRestore();

  const manager = (await f.client(f.owner.id)).libraryRecycle;
  expect(await manager.purgePending.query(f.scope)).toEqual([
    expect.objectContaining({
      id: recycled.id,
      operationId: input.operationId,
      lastAttemptFailed: true,
    }),
  ]);
  const retry = {
    ...f.scope,
    kind: recycled.kind,
    id: recycled.id,
    operationId: input.operationId,
  };
  await expect(
    f.reader.libraryRecycle.retryCleanup.mutate(retry)
  ).rejects.toThrow();
  expect((await manager.retryCleanup.mutate(retry)).cleanup).toBe("cleaned");
  expect(await manager.purgePending.query(f.scope)).toEqual([]);
  await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await f.upload("xyz", "新资料")).status).toBe(201);
});

it("finishes an interrupted cleanup whose original was already unlinked, and leaves neighboring files intact", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  const unaffected = await f.upload("neighbor bytes", "同目录其他文件");
  expect(unaffected.status).toBe(201);
  const neighbor = (await unaffected.json()).item;
  const recycled = await f.recycle(String(file.id), file.version),
    input = await confirm(f, recycled);
  const unlinkOriginal = cleaner.cleanLibraryOriginal;
  vi.spyOn(cleaner, "cleanLibraryOriginal").mockImplementationOnce(
    async (...args) => {
      await unlinkOriginal(...args);
      throw Error(
        "synthetic interruption after unlink, before acknowledgement"
      );
    }
  );
  expect((await f.writer.libraryRecycle.purge.mutate(input)).cleanup).toBe(
    "pending"
  );
  await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
  const fresh = (await f.client(f.owner.id)).libraryRecycle;
  expect(await fresh.purgePending.query(f.scope)).toEqual([
    expect.objectContaining({ id: recycled.id }),
  ]);
  expect(
    (
      await fresh.retryCleanup.mutate({
        ...f.scope,
        kind: recycled.kind,
        id: recycled.id,
        operationId: input.operationId,
      })
    ).cleanup
  ).toBe("cleaned");
  expect(await (await f.download(neighbor.id)).text()).toBe("neighbor bytes");
});

it("purges a project repository locally while preserving external-event history and makes no remote Git requests", async () => {
  const f = await fixture();
  const binding = db
    .insert(schema.projectRepositories)
    .values({
      ...f.scope,
      owner: "synthetic-org",
      name: "shared",
      createdBy: f.owner.id,
    })
    .returning()
    .get();
  const history = db
    .insert(schema.externalEvents)
    .values({
      ...f.scope,
      repositoryId: binding.id,
      externalId: "historical-event",
      eventType: "push",
      title: "Prior change",
      occurredAt: new Date(),
    })
    .returning()
    .get();
  const id = "github:" + binding.id;
  const record = (await f.writer.libraryRepositories.list.query(f.scope)).find(
    row => row.id === id
  )!;
  const recycled = await f.recycle(id, record.version, "repository"),
    input = await confirm(f, recycled);
  const remote = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("unexpected remote call"));
  expect((await f.writer.libraryRecycle.purge.mutate(input)).cleanup).toBe(
    "none"
  );
  expect(remote).not.toHaveBeenCalled();
  expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([]);
  expect(await f.reader.libraryRepositories.list.query(f.scope)).toEqual([]);
  expect(
    db
      .select()
      .from(schema.externalEvents)
      .where(eq(schema.externalEvents.id, history.id))
      .get()
  ).toEqual(history);
  await expect(
    f.writer.libraryRecycle.change.mutate({
      ...recycled,
      action: "restore",
      operationId: randomUUID(),
    })
  ).rejects.toThrow();
});

it("rechecks the original operator after handover, and permits an administrator to finish", async () => {
  const f = await fixture(),
    { file, target } = await f.original();
  const recycled = await f.recycle(String(file.id), file.version),
    input = await confirm(f, recycled);
  db.update(schema.projects)
    .set({ ownerUserId: f.member.id })
    .where(eq(schema.projects.id, f.project.id))
    .run();
  await expect(
    f.writer.libraryRecycle.purge.mutate(input)
  ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  expect(await readFile(target, "utf8")).toBe(documentBytes);
  const manager = (await f.client(f.admin.id)).libraryRecycle;
  const preview = await manager.purgePreview.query(recycled);
  expect(
    (
      await manager.purge.mutate({
        ...recycled,
        confirmationToken: preview.confirmationToken,
        operationId: randomUUID(),
      })
    ).cleanup
  ).toBe("cleaned");
  expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([]);
});

it("purges a plain repository link once without changing another link in the project", async () => {
  const f = await fixture();
  const save = (name: string) =>
    f.writer.libraryRepositories.save.mutate({
      ...f.scope,
      id: null,
      name,
      branch: "main",
      url: `https://example.org/team/${name}`,
      maintainerId: f.member.id,
      description: "synthetic",
      expectedVersion: 0,
      operationId: randomUUID(),
    });
  const first = await save("first"),
    neighbor = await save("second");
  const target = await f.recycle(first.id, first.version, "repository");
  const preview = await f.writer.libraryRecycle.purgePreview.query(target);
  expect(preview.effect).toBe("remove-record");
  const input = {
    ...target,
    operationId: randomUUID(),
    confirmationToken: preview.confirmationToken,
  };
  const result = await f.writer.libraryRecycle.purge.mutate(input);
  expect(result.cleanup).toBe("none");
  expect(await f.writer.libraryRecycle.purge.mutate(input)).toEqual(result);
  expect(await f.reader.libraryRecycle.list.query(f.scope)).toEqual([]);
  expect(
    (await f.reader.libraryRepositories.list.query(f.scope)).map(row => row.id)
  ).toEqual([neighbor.id]);
});
it("keeps original bytes when a new shared owner is present before retrying failed cleanup", async () => {
  const f = await fixture();
  const { file, target } = await f.original();
  const recycled = await f.recycle(String(file.id), file.version);
  const input = await confirm(f, recycled);
  vi.spyOn(cleaner, "cleanLibraryOriginal").mockRejectedValueOnce(
    Error("synthetic I/O error")
  );
  expect((await f.writer.libraryRecycle.purge.mutate(input)).cleanup).toBe(
    "pending"
  );
  const other = f.newProject("RESTORED-REFERENCE", f.outsider.id);
  const shared = db
    .insert(schema.sourceDocuments)
    .values({
      projectId: other.id,
      customerGroupId: f.group.id,
      sourceType: "file",
      title: "Historical file owner",
      storageKey: file.storageKey,
      originalFileName: file.originalFileName,
      fileSize: file.fileSize,
      fileSha256: file.fileSha256,
      occurredAt: new Date(),
      createdBy: f.outsider.id,
    })
    .returning()
    .get();
  const receipt = await f.writer.libraryRecycle.retryCleanup.mutate({
    ...f.scope,
    kind: "file",
    id: recycled.id,
    operationId: input.operationId,
  });
  expect(receipt.cleanup).toBe("retained");
  expect(await f.writer.libraryRecycle.purgePending.query(f.scope)).toEqual([]);
  expect(await readFile(target, "utf8")).toBe(documentBytes);
  expect(
    db
      .select()
      .from(schema.sourceDocuments)
      .where(eq(schema.sourceDocuments.id, shared.id))
      .get()
  ).toEqual(shared);
});
