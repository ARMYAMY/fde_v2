import { beforeAll, beforeEach, afterEach, afterAll, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";

// Bind only the connection to a dedicated real SQLite file; HTTP, SQL and transactions stay real.
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "library-repositories.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";


import { env } from "../../api/lib/env";

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
  sqlite.exec(readFileSync("db/bootstrap/library-repositories.sql", "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT library_records"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO library_records; RELEASE library_records");
});
afterAll(() => sqlite.close());

async function fixture() {
  const people = ["owner", "member", "collaborator", "outsider"].map(username =>
    db.insert(schema.users).values({ username, passwordHash: "synthetic-unused-hash", role: "user", status: "approved" }).returning().get());
  const [owner, member, collaborator, outsider] = people;
  const group = db.insert(schema.customerGroups).values({ name: "Synthetic", normalizedName: "synthetic" }).returning().get();
  const project = db.insert(schema.projects).values({ code: "PEOPLE", name: "Synthetic repositories", accessLevel: "restricted", customerGroupId: group.id, ownerUserId: owner.id }).returning().get();
  for (const person of [owner, member, collaborator])
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: person.id, role: person.id === owner.id ? "owner" : "developer", createdBy: owner.id }).run();
  async function client(userId: number, loseResponse = false) {
    const token = await issueAccessToken(userId, 0);
    return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
      url: "http://fixture.invalid/api/trpc", transformer: superjson,
      headers: { Authorization: `Bearer ${token}` },
      fetch: async (input, init) => {
        const response = await app.fetch(new Request(String(input), init));
        if (loseResponse) throw Error("Synthetic lost response");
        return response;
      },
    })] });
  }

  const api = (await client(owner.id)).libraryRepositories;
  const input = { projectId: project.id, id: null, operationId: randomUUID(), expectedVersion: 0,
    name: "Example", url: "https://EXAMPLE.org:443/Team/App/", branch: "stable", maintainerId: member.id, description: "Synthetic" };
  return {api, client, owner, member, outsider, project, input};
}

it("recovers a lost create response and rejects changed replay, duplicate fields, and stale edits", async () => {
  const {api,client,input,owner,member} = await fixture();
  await expect((await client(owner.id,true)).libraryRepositories.save.mutate(input)).rejects.toThrow();
  const created = await api.save.mutate(input);
  expect(created).toMatchObject({url:"https://example.org/Team/App",version:1,createdBy:owner.id});
  expect(await api.verify.query(input)).toEqual(created);
  expect(await (await client(member.id)).libraryRepositories.list.query(input)).toEqual([created]);
  for (const patch of [{description:"changed"}, {operationId:randomUUID(),name:"Different"},
    {operationId:randomUUID(),url:"https://example.org/another",name:" example "}]) {
    await expect(api.save.mutate({...input,...patch})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  }
  const update = {...input,id:created.id,expectedVersion:1,operationId:randomUUID(),description:"updated"};
  const saved = await api.save.mutate(update);
  await expect(api.save.mutate({...update,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  expect(await api.list.query(input)).toEqual([saved]);
  sqlite.exec("CREATE TEMP TRIGGER reject_receipt BEFORE INSERT ON library_repository_receipts BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  await expect(api.save.mutate({...update,operationId:randomUUID(),expectedVersion:saved.version,description:"rollback"})).rejects.toThrow();
  expect(await api.list.query(input)).toEqual([saved]);
});

it("checks writer scope, project ownership, input and membership before storing anything", async () => {
  const {api,client,input,outsider,member,owner,project} = await fixture();
  const denied = (await client(outsider.id)).libraryRepositories;
  await expect(denied.list.query(input)).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  await expect(denied.save.mutate(input)).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  db.insert(schema.projectMembers).values({projectId:project.id,userId:outsider.id,role:"observer",createdBy:owner.id}).run();
  expect(await denied.list.query(input)).toEqual([]);
  await expect(denied.save.mutate(input)).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
  const other = db.insert(schema.projects).values({code:"OTHER",name:"Other",customerGroupId:project.customerGroupId,ownerUserId:owner.id}).returning().get();
  db.insert(schema.projectMembers).values({projectId:other.id,userId:owner.id,role:"owner",createdBy:owner.id}).run();
  const created = await api.save.mutate(input);
  await expect(api.save.mutate({...input,id:created.id,projectId:other.id,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  for (const url of ["file:///tmp/example","https://user:synthetic@example.org/app","https://example.org/app?token=synthetic"]) {
    await expect(api.save.mutate({...input,url})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
  }
  db.update(schema.users).set({status:"disabled"}).where(eq(schema.users.id,member.id)).run();
  db.update(schema.projectMembers).set({leftAt:new Date()}).where(eq(schema.projectMembers.userId,outsider.id)).run();
  for (const maintainerId of [member.id,outsider.id]) {
    await expect(api.save.mutate({...input,name:"Second",url:"https://example.org/Second",maintainerId,operationId:randomUUID()}))
      .rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
  }
  expect((await api.save.mutate({...input,id:created.id,expectedVersion:1,operationId:randomUUID()})).maintainerId).toBe(member.id);
});

it("maintains binding metadata without changing integration identity or branch", async () => {
  const {api,input,owner} = await fixture();
  const binding = db.insert(schema.projectRepositories).values({projectId:input.projectId,owner:"fixture",name:"bound",defaultBranch:"stable",createdBy:owner.id}).returning().get();
  const original = env.featureProjectGithubSync;
  Object.assign(env, {featureProjectGithubSync: true});
  try {
  const row = (await api.list.query(input)).find(r=>r.id==="github:"+binding.id)!;
  const edit = {...input,id:row.id,url:row.url,branch:row.branch};
  await expect(api.save.mutate({...edit,branch:"other"})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
  expect(await api.save.mutate(edit)).toMatchObject({name:"Example",id:row.id,version:1});
  expect(db.select().from(schema.projectRepositories).all()).toEqual([binding]);
  } finally { Object.assign(env, {featureProjectGithubSync: original}); }
});
