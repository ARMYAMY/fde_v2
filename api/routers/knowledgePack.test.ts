import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
vi.mock("../lib/env", async original => {
  const mod = await original<typeof import("../lib/env")>();
  return { ...mod, env: { ...mod.env, featureProjectSpace: true, featureProjectMemoryWrite:true,
    featureProjectPlan:true, featureProjectDelivery:true, visitAiAnalysisEnabled: false } };
});

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";



const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  // Use the shipped migration instead of creating tables during an API request.
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/customer-visit-materials.sql", import.meta.url), "utf8"));
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT customer_access_test"));
afterEach(() => sqlite.exec("ROLLBACK TO customer_access_test; RELEASE customer_access_test"));
afterAll(() => sqlite.close());

type TestUser = {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
};

function createUser(role: "user" | "admin", username: string): TestUser {
  return db
    .insert(schema.users)
    .values({
      username,
      passwordHash: "fixture_hash",
      displayName: username,
      role,
      status: "approved",
      tokenVersion: 0,
    })
    .returning()
    .get();
}

function callerFor(user: TestUser) {
  return appRouter.createCaller({
    user,
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}


describe("knowledge pack adoption", () => {


  function fixture() {
    const actor = createUser("user", "owner");
    const api = callerFor(actor).knowledgePack;
    const input = {
      requestId: randomUUID(),
      visit: { slug: "ignored", name: "合成客户", data: { customer_summary: "摘要", faq: [{question:"问",answer:"答"}] }, transcriptText: "合成原文" },
      project: { target: { kind: "new" as const, name: "合成项目" }, changes: { objective: "目标" } },
    };
    return { api, input };
  }

  it("uses a single receipt for customer-only saves and keeps the historical entry available",async()=>{
    const customer=callerFor(createUser("user","bridge")).customer;
    const visit={slug:"legacy",name:"合成客户",industry:"制造业",data:{customer_summary:"摘要"},transcriptText:"正文"};
    const request={...visit,requestId:randomUUID()};
    const saved=await customer.createFromPack(request);
    expect(await customer.createFromPack(request)).toMatchObject({customerId:saved.customerId,slug:saved.slug});
    await expect(customer.createFromPack({...request,requestId:randomUUID()})).rejects.toMatchObject({code:"CONFLICT"});
    expect(db.select().from(schema.customers).all()).toHaveLength(1);
    expect(sqlite.prepare("SELECT visit_id,version,content FROM customer_visit_materials").all())
      .toEqual([{visit_id:saved.customerId,version:1,content:"正文"}]);
    const master=db.select().from(schema.customerMasterProfiles).get()!;
    expect(master.industry).toBe("制造业");
    expect(await customer.createFromPack({...visit,customerGroupId:master.customerGroupId})).toMatchObject({slug:"legacy"});
  });

  it("writes both or neither, replays a lost response and protects the project version", async () => {
    const { api, input } = fixture();
    const first = await api.adopt(input);
    expect(await api.adopt(input)).toMatchObject({ replay:true, slug:first.slug, projectId:first.projectId });
    expect(db.select().from(schema.customers).all()).toHaveLength(1);
    expect(db.select().from(schema.faqItems).all()).toHaveLength(1);
    const [row] = await api.projects();
    expect(row.objective).toBe("目标");
    expect(db.select().from(schema.customers).get()?.customerGroupId).toBe(row.customerGroupId);
    const edit = {
      requestId: randomUUID(), customerGroupId: row.customerGroupId,
      project: { target: { kind: "existing" as const, id:row.id, version:row.version }, changes: { scope:"范围" } },
    };
    await expect(callerFor(createUser("user","other")).knowledgePack.adopt(edit)).rejects.toMatchObject({code:"FORBIDDEN"});
    await api.adopt(edit);
    await expect(api.adopt({...edit,requestId:randomUUID()})).rejects.toMatchObject({code:"CONFLICT"});
    expect((await api.projects())[0].scope).toBe("范围");
    expect(db.select().from(schema.customers).all()).toHaveLength(1);
    await expect(api.adopt({...edit,requestId:randomUUID(), customerGroupId:row.customerGroupId+1})).rejects.toMatchObject({code:"FORBIDDEN"});
  });

  it("binds the master and checks current ownership before replaying generated IDs", async () => {
    const { api, input } = fixture();
    const result = await api.adopt(input);
    const owner = db.select().from(schema.users).get()!;
    expect(db.select().from(schema.customerMasterProfiles).get()).toMatchObject({
      customerGroupId: result.customerGroupId, initialFollowerUserId: owner.id,
    });
    const { faq, customer_summary } = input.visit.data;
    expect(await api.adopt({...input, visit:{...input.visit, data:{faq, customer_summary}}}))
      .toMatchObject({replay:true, visitId:result.visitId});
    await expect(api.adopt({...input, visit:{...input.visit, data:{customer_summary:"改动"}}}))
      .rejects.toMatchObject({code:"CONFLICT"});
    const other = createUser("user", "next");
    db.update(schema.customerMasterProfiles).set({initialFollowerUserId:other.id}).run();
    await expect(api.adopt(input)).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(api.adopt({requestId:randomUUID(),customerGroupId:result.customerGroupId,
      project:{...input.project,target:{kind:"new",name:"撤权后新建"}}})).rejects.toMatchObject({code:"FORBIDDEN"});
    db.update(schema.customerMasterProfiles).set({initialFollowerUserId:owner.id}).run();
    db.update(schema.projects).set({ownerUserId:other.id}).run();
    await expect(api.adopt(input)).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(db.select().from(schema.customers).all()).toHaveLength(1);
  });

  it("applies selected children alone, replays their mappings and rolls back an invalid requirement", async()=>{
    const { api, input } = fixture();
    const saved = await api.adopt(input);
    const [row] = await api.projects();
    const draft = {
      requestId:randomUUID(),customerGroupId:row.customerGroupId,
      project:{target:{kind:"existing" as const,id:row.id,version:row.version},changes:{},
        sourceText:"核对交付范围，安排复盘",items:[
          {key:"T",kind:"task" as const,text:"复盘",quote:"安排复盘",requirement:"R"},
          {key:"R",kind:"requirement" as const,text:"交付范围",quote:"核对交付范围"},
        ]},
    };
    await expect(api.adopt({...draft,project:{...draft.project,items:[draft.project.items[0]]}}))
      .rejects.toMatchObject({code:"BAD_REQUEST"});
    await expect(api.adopt({...draft,project:{...draft.project,sourceText:"不相干材料"}}))
      .rejects.toMatchObject({code:"BAD_REQUEST"});
    const result = await api.adopt(draft);
    expect(result.projectId).toBe(saved.projectId);
    expect(result.itemRefs).toHaveLength(2);
    expect(await api.adopt(draft)).toMatchObject({replay:true,itemRefs:result.itemRefs});
    expect(db.select().from(schema.customers).all()).toHaveLength(1);
  });

  it("rolls back the visit and group on a later project failure", async () => {
    const { api, input } = fixture();
    sqlite.exec("CREATE TRIGGER reject_project BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
    await expect(api.adopt(input)).rejects.toThrow();
    for (const table of [schema.customers, schema.customerMasterProfiles, schema.customerGroups, schema.transcripts, schema.faqItems])
      expect(db.select().from(table).all()).toHaveLength(0);
  });
});
