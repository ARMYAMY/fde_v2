import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
const architectureFixture = await vi.hoisted(async () => {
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
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { issueAccessToken } from "../../api/services/authToken";
import { architectureLimits } from "@contracts/projectArchitecture";

vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

const app = createApp(),
  db = getDb(),
  sqlite = getSqliteClient();
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);
let owner: string, member: string, viewer: string, outsider: string;
function client(token: string, drop = false) {
  return createTRPCProxyClient<AppRouter>({
    links: [
      httpBatchLink({
        url: "http://fixture.invalid/api/trpc",
        transformer: superjson,
        headers: { Authorization: `Bearer ${token}` },
        fetch: async (url, init) => {
          const response = await app.fetch(new Request(String(url), init));
          if (
            drop &&
            String(url).includes("project.saveArchitecture") &&
            response.ok
          )
            throw Error("Synthetic lost commit response");
          return response;
        },
      }),
    ],
  });
}
async function upload(
  token = owner,
  projectId = 1,
  draftId: string = randomUUID(),
  key: string = randomUUID(),
  bytes: Uint8Array = png,
  name = "system.png",
  type = "image/png"
) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], name, { type }));
  form.set("draftId", draftId);
  form.set("key", key);
  const response = await app.request(
    `/api/project-architecture/${projectId}/uploads`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }
  );
  return { response, draftId, key };
}
function commit(
  draftId: string,
  system: string[],
  business: string[] = [],
  expectedVersion = 0,
  projectId = 1
) {
  return {
    projectId,
    draftId,
    operationId: randomUUID(),
    expectedVersion,
    system,
    business,
  };
}
async function image(key: string, token = viewer, projectId = 1) {
  return app.request(`/api/project-architecture/${projectId}/images/${key}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}
beforeAll(async () => {
  if (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .length
  )
    throw Error("Architecture fixture requires a new owned database");
  for (const statement of await generateSQLiteMigration(
    await generateSQLiteDrizzleJson({}),
    await generateSQLiteDrizzleJson(schema)
  ))
    sqlite.exec(statement);
}, 30000);
beforeEach(async () => {
  sqlite.exec("SAVEPOINT architecture_fixture");
  for (let id = 1; id <= 4; id++)
    db.insert(schema.users)
      .values({
        id,
        username: `arch-${id}`,
        role: "user",
        status: "approved",
        passwordHash: "fixture-only",
      })
      .run();
  db.insert(schema.customerGroups)
    .values({
      id: 1,
      name: "Synthetic architecture customer",
      normalizedName: "architecture",
    })
    .run();
  for (let id = 1; id <= 2; id++)
    db.insert(schema.projects)
      .values({
        id,
        code: `ARCH-${id}`,
        name: `Architecture ${id}`,
        customerGroupId: 1,
        ownerUserId: 1,
        accessLevel: "restricted",
        background: "Preserve project text",
      })
      .run();
  for (const [userId, role] of [
    [1, "owner"],
    [2, "developer"],
    [3, "observer"],
  ] as const)
    db.insert(schema.projectMembers)
      .values({ projectId: 1, userId, role, createdBy: 1 })
      .run();
  db.insert(schema.projectMembers)
    .values({ projectId: 2, userId: 1, role: "owner", createdBy: 1 })
    .run();
  [owner, member, viewer, outsider] = await Promise.all(
    [1, 2, 3, 4].map(id => issueAccessToken(id, 0))
  );
});
afterEach(() =>
  sqlite.exec("ROLLBACK TO architecture_fixture; RELEASE architecture_fixture")
);
afterAll(() => {
  sqlite.close();
  for (const [key, value] of Object.entries(architectureFixture.previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("architecture files and atomic shared collections", () => {
  it("stages without publishing, atomically orders both sections, shares by project view permission and retains historical originals", async () => {
    const first = await upload();
    const second = await upload(
      owner,
      1,
      first.draftId,
      randomUUID(),
      png,
      "business.png"
    );
    expect(first.response.status).toBe(200);
    expect(second.response.status).toBe(200);
    expect(
      (await client(viewer).project.getArchitecture.query({ projectId: 1 }))
        .system
    ).toEqual([]);
    expect((await image(first.key)).status).toBe(404);
    expect(
      db.select().from(schema.projects).where(eq(schema.projects.id, 1)).get()
        ?.version
    ).toBe(0);
    const body = commit(first.draftId, [second.key, first.key]);
    const saved = await client(owner).project.saveArchitecture.mutate(body);
    expect(saved.system.map(p => p.id)).toEqual([second.key, first.key]);
    expect(
      (await client(member).project.getArchitecture.query({ projectId: 1 }))
        .version
    ).toBe(1);
    const read = await image(first.key);
    expect(read.status).toBe(200);
    expect(read.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await read.arrayBuffer())).toEqual(png);
    await client(member).project.saveArchitecture.mutate(
      commit(randomUUID(), [], [], 1)
    );
    expect(
      (await client(viewer).project.getArchitecture.query({ projectId: 1 }))
        .system
    ).toEqual([]);
    expect(
      (
        await client(viewer).project.getArchitecture.query({
          projectId: 1,
          version: 1,
        })
      ).system
    ).toHaveLength(2);
    expect((await image(first.key)).status).toBe(200);
    expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(0);
    expect(
      db.select().from(schema.projects).where(eq(schema.projects.id, 1)).get()
        ?.background
    ).toBe("Preserve project text");
  });
  it("rejects anonymous, readonly and cross-project operations without expanding source download authorization", async () => {
    const item = await upload();
    expect((await upload(viewer)).response.status).toBe(403);
    expect((await upload(outsider)).response.status).toBe(404);
    expect(
      (
        await app.request("/api/project-architecture/1/uploads", {
          method: "POST",
        })
      ).status
    ).toBe(401);
    await expect(
      client(viewer).project.saveArchitecture.mutate(
        commit(item.draftId, [item.key])
      )
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      client(owner).project.saveArchitecture.mutate(
        commit(item.draftId, [item.key], [], 0, 2)
      )
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await client(owner).project.saveArchitecture.mutate(
      commit(item.draftId, [item.key])
    );
    expect((await image(item.key, outsider)).status).toBe(404);
    expect((await image(item.key, owner, 2)).status).toBe(404);
    await expect(
      client(outsider).project.getArchitecture.query({ projectId: 1 })
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });
  it("checks MIME, extension, signatures, size and section count on the server", async () => {
    for (const [name, type, content] of [
      ["a.svg", "image/svg+xml", png],
      ["a.png", "image/jpeg", png],
      ["a.jpg", "image/jpeg", png],
      ["a.png", "image/png", Buffer.from("wrong")],
      ["a.png", "image/png", Buffer.alloc(0)],
    ] as const) {
      expect(
        (
          await upload(
            owner,
            1,
            randomUUID(),
            randomUUID(),
            content,
            name,
            type
          )
        ).response.status
      ).toBe(400);
    }
    expect(
      (
        await upload(
          owner,
          1,
          randomUUID(),
          randomUUID(),
          Buffer.alloc(architectureLimits.fileBytes + 1)
        )
      ).response.status
    ).toBe(400);
    await expect(
      client(owner).project.saveArchitecture.mutate(
        commit(
          randomUUID(),
          Array.from({ length: 11 }, () => randomUUID())
        )
      )
    ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    const id = randomUUID();
    await expect(
      client(owner).project.saveArchitecture.mutate(
        commit(randomUUID(), [id], [id])
      )
    ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(
      db.select().from(schema.projectArchitectureRevisions).all()
    ).toHaveLength(0);
  });
  it("recovers a lost upload response by the same identity and refuses rebinding an identity", async () => {
    const item = await upload();
    const again = await upload(owner, 1, item.draftId, item.key);
    expect(again.response.status).toBe(200);
    expect(
      db.select().from(schema.projectArchitectureFiles).all()
    ).toHaveLength(1);
    expect(
      (await upload(member, 1, item.draftId, item.key)).response.status
    ).toBe(409);
    expect(
      (await upload(owner, 1, item.draftId, item.key, png, "different.png"))
        .response.status
    ).toBe(409);
  });
  it("makes publication retries idempotent even after another member publishes a later version", async () => {
    const item = await upload();
    const body = commit(item.draftId, [item.key]);
    await expect(
      client(owner, true).project.saveArchitecture.mutate(body)
    ).rejects.toThrow();
    const confirmed = await client(
      owner
    ).project.getArchitectureOperation.query({
      projectId: 1,
      operationId: body.operationId,
    });
    expect(confirmed?.version).toBe(1);
    await client(member).project.saveArchitecture.mutate(
      commit(randomUUID(), [], [], 1)
    );
    expect(
      (await client(owner).project.saveArchitecture.mutate(body)).version
    ).toBe(1);
    expect(
      (await client(owner).project.getArchitecture.query({ projectId: 1 }))
        .version
    ).toBe(2);
    await expect(
      client(owner).project.saveArchitecture.mutate({ ...body, system: [] })
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(
      db.select().from(schema.projectArchitectureRevisions).all()
    ).toHaveLength(2);
  });
  it("rejects stale whole collections instead of overwriting another publication", async () => {
    const item = await upload();
    await client(member).project.saveArchitecture.mutate(
      commit(randomUUID(), [])
    );
    await expect(
      client(owner).project.saveArchitecture.mutate(
        commit(item.draftId, [item.key])
      )
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(
      (await client(owner).project.getArchitecture.query({ projectId: 1 }))
        .system
    ).toEqual([]);
  });
  it("rolls back publication, project version, audit and outbox together after file upload succeeds", async () => {
    const item = await upload();
    const body = commit(item.draftId, [item.key]);
    sqlite.exec(
      "CREATE TEMP TRIGGER fail_arch_outbox BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT,'fixture outbox failure'); END"
    );
    try {
      await expect(
        client(owner).project.saveArchitecture.mutate(body)
      ).rejects.toThrow();
    } finally {
      sqlite.exec("DROP TRIGGER fail_arch_outbox");
    }
    expect(
      (await client(owner).project.getArchitecture.query({ projectId: 1 }))
        .version
    ).toBe(0);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
    const row = db.select().from(schema.projectArchitectureFiles).get()!;
    expect(row.state).toBe("staged");
    expect(
      fs.existsSync(path.join(process.env.PROJECT_FILE_ROOT!, row.storageKey))
    ).toBe(true);
    expect(
      (await client(owner).project.saveArchitecture.mutate(body)).version
    ).toBe(1);
  });
  it("abandons only uncommitted draft files, and never collects published/history originals", async () => {
    const old = await upload();
    await client(owner).project.saveArchitecture.mutate(
      commit(old.draftId, [old.key])
    );
    const staged = await upload();
    await client(owner).project.discardArchitectureDraft.mutate({
      projectId: 1,
      draftId: staged.draftId,
    });
    const row = db
      .select()
      .from(schema.projectArchitectureFiles)
      .where(eq(schema.projectArchitectureFiles.key, staged.key))
      .get()!;
    expect(row.clearedAt).not.toBeNull();
    expect(
      fs.existsSync(path.join(process.env.PROJECT_FILE_ROOT!, row.storageKey))
    ).toBe(false);
    expect((await image(old.key)).status).toBe(200);
    await expect(
      client(owner).project.saveArchitecture.mutate(
        commit(staged.draftId, [staged.key], [], 1)
      )
    ).rejects.toThrow();
  });
  it("reclaims expired staging on the next upload while retaining a published file with an expired staging timestamp", async () => {
    const old = await upload();
    await client(owner).project.saveArchitecture.mutate(
      commit(old.draftId, [old.key])
    );
    const temporary = await upload();
    db.update(schema.projectArchitectureFiles)
      .set({ expiresAt: new Date(0) })
      .run();
    expect((await upload()).response.status).toBe(200);
    const stale = db
      .select()
      .from(schema.projectArchitectureFiles)
      .where(eq(schema.projectArchitectureFiles.key, temporary.key))
      .get()!;
    expect(stale.state).toBe("discarded");
    expect(stale.clearedAt).not.toBeNull();
    expect((await image(old.key)).status).toBe(200);
  });
  it("refuses missing/corrupt originals before changing the collection", async () => {
    const item = await upload();
    const row = db.select().from(schema.projectArchitectureFiles).get()!;
    fs.writeFileSync(
      path.join(process.env.PROJECT_FILE_ROOT!, row.storageKey),
      Buffer.alloc(png.length)
    );
    await expect(
      client(owner).project.saveArchitecture.mutate(
        commit(item.draftId, [item.key])
      )
    ).rejects.toThrow();
    expect(
      (await client(owner).project.getArchitecture.query({ projectId: 1 }))
        .version
    ).toBe(0);
  });
  it("enforces project storage quota and removes the unassociated file after a rejected metadata insert", async () => {
    await upload();
    db.update(schema.projectArchitectureFiles)
      .set({ size: architectureLimits.projectBytes })
      .run();
    const directory = path.join(
      process.env.PROJECT_FILE_ROOT!,
      "architecture",
      "1"
    );
    const filesBefore = fs.readdirSync(directory).sort();
    const next = await upload();
    expect(next.response.status).toBe(400);
    expect(
      db.select().from(schema.projectArchitectureFiles).all()
    ).toHaveLength(1);
    expect(fs.readdirSync(directory).sort()).toEqual(filesBefore);
  });
  it.each(["write", "close"] as const)(
    "removes only the newly created image after a %s failure",
    async failure => {
      let filename = "";
      let opened!: FileHandle;
      const fault = new Error(`Synthetic architecture ${failure} failure`);
      vi.mocked(open).mockImplementationOnce(async (file, flags, mode) => {
        filename = String(file);
        const handle = await fs.promises.open(file, flags, mode);
        opened = handle;
        if (failure === "write") {
          vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
            const prefix = png.subarray(0, 8);
            await handle.write(prefix);
            expect(fs.readFileSync(filename)).toEqual(prefix);
            throw fault;
          });
        } else {
          const close = handle.close.bind(handle);
          vi.spyOn(handle, "close").mockImplementationOnce(async () => {
            await close();
            expect(fs.readFileSync(filename)).toEqual(png);
            throw fault;
          });
        }
        return handle;
      });

      const { response } = await upload();
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: fault.message });
      expect(opened.fd).toBe(-1);
      expect(fs.existsSync(filename)).toBe(false);
      expect(
        db.select().from(schema.projectArchitectureFiles).all()
      ).toHaveLength(0);
    }
  );
  it("preserves the original bytes when an exclusive upload path already exists", async () => {
    let filename = "";
    const original = Buffer.from("Existing architecture file");
    vi.mocked(open).mockImplementationOnce(async (file, flags, mode) => {
      filename = String(file);
      fs.writeFileSync(filename, original, { flag: "wx" });
      return fs.promises.open(file, flags, mode);
    });

    const { response } = await upload();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("EEXIST"),
    });
    expect(fs.readFileSync(filename)).toEqual(original);
    expect(
      db.select().from(schema.projectArchitectureFiles).all()
    ).toHaveLength(0);
  });
  it("rejects symlink originals instead of following them outside this resource", async () => {
    const item = await upload();
    await client(owner).project.saveArchitecture.mutate(
      commit(item.draftId, [item.key])
    );
    const directory = path.join(
      process.env.PROJECT_FILE_ROOT!,
      "architecture",
      "1"
    );
    const key = `architecture/1/${randomUUID()}.png`;
    const target = path.join(
      process.env.PROJECT_FILE_ROOT!,
      `synthetic-${randomUUID()}.txt`
    );
    fs.writeFileSync(target, png);
    fs.symlinkSync(target, path.join(directory, path.basename(key)));
    db.update(schema.projectArchitectureFiles)
      .set({ storageKey: key })
      .where(eq(schema.projectArchitectureFiles.key, item.key))
      .run();
    expect((await image(item.key)).status).not.toBe(200);
    expect(fs.readFileSync(target)).toEqual(png);
  });
  it("blocks a late publish after cancellation even when the draft only removes already published images", async () => {
    const item = await upload();
    await client(owner).project.saveArchitecture.mutate(
      commit(item.draftId, [item.key])
    );
    const delayed = commit(randomUUID(), [], [], 1);
    await client(owner).project.discardArchitectureDraft.mutate({
      projectId: 1,
      draftId: delayed.draftId,
    });
    await expect(
      client(owner).project.saveArchitecture.mutate(delayed)
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(
      (await client(owner).project.getArchitecture.query({ projectId: 1 }))
        .system
    ).toHaveLength(1);
    expect((await image(item.key)).status).toBe(200);
    expect((await upload(owner, 1, delayed.draftId)).response.status).toBe(409);
    await expect(
      client(member).project.discardArchitectureDraft.mutate({
        projectId: 1,
        draftId: item.draftId,
      })
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
  });
});
