import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CustomerKnowledge } from "../../src/features/customer/CustomerKnowledge";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { readFileSync } from "node:fs";
import * as schema from "@db/schema";
import { revisions } from "@db/repositories/customer/knowledgeRevisions";
import { visitMaterials, visitMaterialBatches, visitMaterialVersions } from "@db/repositories/customer/visitMaterialSchema";
import { applyCustomerKnowledgeIn } from "../../api/application/customer/knowledgeSnapshot";
import { knowledgeSnapshotProcedure } from "../../api/interfaces/customer/knowledgeSnapshot";
import { createRouter } from "../../api/middleware";
import { customerRouter } from "../../api/routers/customer";
import { eq } from "drizzle-orm";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import type { KnowledgeChange } from "@contracts/customerKnowledge";

vi.mock("../../api/services/analysisWorker", () => ({enqueueAnalysis:vi.fn()}));
vi.mock("../../api/queries/connection", async original => {
  const actual = await original<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite);
  return {...actual,getDb:()=>db,getSqliteClient:()=>sqlite};
});

const db = getDb();
const sqlite = getSqliteClient();
const actor = {id:1,role:"user",username:"owner",displayName:null};
const router = createRouter({knowledgeSnapshot:knowledgeSnapshotProcedure});
const read = () => router.createCaller({
  user:actor,req:new Request("http://fixture.invalid"),resHeaders:new Headers(),
}).knowledgeSnapshot({customerGroupId:1});
const apply = (input:KnowledgeChange) => db.transaction(tx => applyCustomerKnowledgeIn(tx,actor,input));

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({...schema,revisions});
  for (const sql of await generateSQLiteMigration(empty,current)) sqlite.exec(sql);
  for (const file of ["customer-visit-materials","customer-material-organization"]) {
    sqlite.exec(readFileSync(new URL("../../db/bootstrap/"+file+".sql",import.meta.url),"utf8"));
  }
},30000);
beforeEach(() => {
  sqlite.exec("SAVEPOINT knowledge");
  for (const id of [1,2]) db.insert(schema.users).values({id,username:"test"+id,
    passwordHash:"test",status:"approved",role:"user",tokenVersion:0}).run();
  db.insert(schema.customerGroups).values({id:1,name:"测试",normalizedName:"测试"}).run();
  db.insert(schema.customerMasterProfiles).values({customerGroupId:1,initialFollowerUserId:1}).run();
  for (const visitId of [1,2,3]) {
    db.insert(schema.customers).values({id:visitId,customerGroupId:1,userId:1,
      name:"测试",slug:"visit"+visitId,data:{customer_summary:"未确认稿"}}).run();
    db.insert(visitMaterials).values({visitId,version:1,content:"测试",requestHash:"demo"}).run();
    db.insert(visitMaterialBatches).values({id:visitId,visitId,submissionId:"op",requestHash:"demo"}).run();
    db.insert(visitMaterialVersions).values({visitId,version:1,batchId:visitId}).run();
  }
});
afterEach(() => sqlite.exec("ROLLBACK TO knowledge; RELEASE knowledge"));
afterAll(() => sqlite.close());

async function initial():Promise<KnowledgeChange> {
  return {customerGroupId:1,reviewId:"R1",expectedSnapshotVersion:(await read()).snapshotVersion,
    source:{visitId:1,version:1,batchId:1},items:[
      {candidateKey:"A",operation:"create",fieldKey:"need",value:"保留旧值"},
      {candidateKey:"B",operation:"create",fieldKey:"overview",value:"首访"},
    ]};
}

it("accumulates selected facts, rejects stale edits and keeps the old version after rollback",async () => {
  expect((await read()).items).toEqual([]);
  const input = await initial();
  const first = apply(input);
  const second:KnowledgeChange = {...input,reviewId:"R2",expectedSnapshotVersion:first.snapshotVersion,
    source:{visitId:2,batchId:2,version:1},items:[
      {candidateKey:"C",operation:"update",fieldKey:"overview",itemId:"main",expectedVersion:1,value:"二访"},
    ]};
  expect(() => db.transaction(tx => { applyCustomerKnowledgeIn(tx,actor,second); throw Error("late"); })).toThrow("late");
  expect((await read()).snapshotVersion).toBe(first.snapshotVersion);
  const changed = apply(second);
  expect(() => apply({...second,reviewId:"other"})).toThrow();
  const next = await read();
  expect(next.items.map(i => i.value)).toEqual(["保留旧值","二访"]);
  // This server render consumes the just-fetched request-scoped result without a second request.
  const client = new QueryClient({defaultOptions:{queries:{refetchOnMount:false}}});
  const load = async ({customerGroupId}:{customerGroupId:number}) => router.createCaller({
    user:actor,req:new Request("http://fixture.invalid"),resHeaders:new Headers(),
  }).knowledgeSnapshot({customerGroupId});
  await client.fetchQuery({queryKey:["customer-knowledge",actor.id,1],queryFn:()=>load({customerGroupId:1})});
  const html = renderToStaticMarkup(createElement(QueryClientProvider,{client},
    createElement(CustomerKnowledge,{actorId:actor.id,customerGroupId:1,load})));
  expect(html).toContain("二访");
  expect(html).toContain("保留旧值");
  expect(html).not.toContain("未确认稿");
  client.clear();
  const evidence:KnowledgeChange = {...second,reviewId:"R3",expectedSnapshotVersion:changed.snapshotVersion,
    items:[{candidateKey:"E",operation:"addEvidence",fieldKey:"need",itemId:first.itemRefs[0].itemId,expectedVersion:1}]};
  const updated = apply(evidence);
  expect((await read()).items[0].sourceRefs).toHaveLength(2);
  expect(() => apply({...input,expectedSnapshotVersion:updated.snapshotVersion})).toThrow();
  apply({...evidence,reviewId:"R4",expectedSnapshotVersion:updated.snapshotVersion,
    items:[{...evidence.items[0],operation:"remove",expectedVersion:2}]});
  expect((await read()).items.map(i => i.value)).toEqual(["二访"]);
  expect(db.select().from(revisions).all()).toHaveLength(5);
});

it("rejects mismatched sources, hides deleted sources and rechecks ownership",async () => {
  const input = await initial();
  expect(() => apply({...input,source:{...input.source,batchId:2}})).toThrow();
  apply(input);
  db.update(schema.customers).set({source:"deleted"}).run();
  expect((await read()).items).toEqual([]);
  db.update(schema.customerMasterProfiles).set({initialFollowerUserId:2}).run();
  await expect(read()).rejects.toMatchObject({code:"FORBIDDEN"});
  expect(() => apply(input)).toThrow();
});

it("honors the current owner over legacy visit ownership and never truncates review IDs",async () => {
  const input = await initial();
  expect(() => apply({...input,reviewId:"a".repeat(129)})).toThrow();
  db.update(schema.customerMasterProfiles).set({initialFollowerUserId:2}).run();
  await expect(read()).rejects.toMatchObject({code:"FORBIDDEN"});
  expect(() => apply(input)).toThrow();
  db.update(schema.customerMasterProfiles).set({initialFollowerUserId:null}).run();
  const restored = await initial();
  apply({...restored,reviewId:"a".repeat(128)});
  expect((await read()).items).toHaveLength(2);
});

it.each(["overview","profile"] as const)("refills deleted %s only from its current tombstone",async fieldKey => {
  const input = await initial();
  const first = apply({...input,items:[{fieldKey,operation:"create",candidateKey:"C",value:"原值"}]});
  apply({...input,reviewId:"delete",expectedSnapshotVersion:first.snapshotVersion,
    items:[{fieldKey,operation:"remove",candidateKey:"D",itemId:"main",expectedVersion:1}]});
  const empty = await read();
  expect(empty.items).toEqual([]);
  expect(empty.deletedSlots).toEqual([{fieldKey,itemId:"main",revision:2}]);
  const refill:KnowledgeChange = {...input,reviewId:"refill",expectedSnapshotVersion:empty.snapshotVersion,
    items:[{fieldKey,operation:"update",candidateKey:"U",itemId:"main",expectedVersion:2,value:"重新确认"}]};
  expect(() => apply({...refill,items:[{...refill.items[0],expectedVersion:1}]})).toThrow();
  apply(refill);
  expect((await read()).items).toMatchObject([{fieldKey,revision:3,value:"重新确认"}]);
  expect(() => apply({...refill,reviewId:"stale"})).toThrow();
  expect(db.select().from(revisions).orderBy(revisions.revision).all().map(r => r.value))
    .toEqual(["原值",null,"重新确认"]);
});

async function deleteVisitA() {
  db.update(schema.users).set({role:"admin"}).where(eq(schema.users.id,2)).run();
  const admin = customerRouter.createCaller({
    user:{...actor,id:2,role:"admin"},req:new Request("http://fixture.invalid"),resHeaders:new Headers(),
  });
  await admin.delete({slug:"visit1"});
  expect(db.select().from(visitMaterialVersions).where(eq(visitMaterialVersions.visitId,1)).all()).toEqual([]);
}

it.each(["overview","profile"] as const)("recovers %s from B only after physical deletion of A",async fieldKey => {
  const input = await initial();
  const first = apply({...input,items:[{fieldKey,operation:"create",candidateKey:"A",value:"原值"}]});
  const refill:KnowledgeChange = {...input,reviewId:"from-B",source:{visitId:2,batchId:2,version:1},
    expectedSnapshotVersion:first.snapshotVersion,
    items:[{fieldKey,operation:"update",candidateKey:"B",itemId:"main",expectedVersion:1,value:"新值"}]};
  // Lose access to A while retaining edit rights to the group and review rights to B.
  db.update(schema.customers).set({userId:2}).where(eq(schema.customers.id,1)).run();
  expect(await read()).toMatchObject({items:[],deletedSlots:[]});
  expect(() => apply(refill)).toThrow(/无法访问/);
  db.update(schema.customers).set({userId:1}).where(eq(schema.customers.id,1)).run();
  expect((await read()).items[0].value).toBe("原值");

  await deleteVisitA();
  const empty = await read();
  expect(empty.items).toEqual([]);
  expect(empty.deletedSlots).toEqual([{fieldKey,itemId:"main",revision:1}]);
  expect(() => apply(refill)).toThrow(/重新核对/);
  const retry = {...refill,expectedSnapshotVersion:empty.snapshotVersion};
  const item = retry.items[0];
  expect(() => apply({...retry,items:[{...item,expectedVersion:2}]})).toThrow(/重新核对/);
  expect(() => apply({...retry,source:input.source})).toThrow(/无法访问/);
  expect(() => apply({...retry,items:[{...item,operation:"addEvidence",value:undefined}]})).toThrow(/无法访问/);
  expect(() => db.transaction(tx => {
    applyCustomerKnowledgeIn(tx,actor,retry);
    throw Error("late");
  })).toThrow("late");
  expect(await read()).toEqual(empty);
  apply(retry);
  expect((await read()).items).toEqual([{fieldKey,itemId:"main",revision:2,value:"新值",sourceRefs:[retry.source]}]);
  expect(db.select().from(revisions).orderBy(revisions.revision).all().map(r => r.value)).toEqual(["原值","新值"]);
  expect(() => apply({...retry,reviewId:"stale"})).toThrow(/重新核对/);
});

it("does not recover over a surviving inaccessible source",async () => {
  const input = await initial();
  const first = apply({...input,items:[input.items[1]]});
  const slot = {fieldKey:"overview",itemId:"main",candidateKey:"second"} as const;
  apply({...input,reviewId:"evidence",expectedSnapshotVersion:first.snapshotVersion,
    source:{visitId:2,batchId:2,version:1},items:[{...slot,operation:"addEvidence",expectedVersion:1}]});
  await deleteVisitA();
  db.update(schema.customers).set({userId:2}).where(eq(schema.customers.id,2)).run();
  const hidden = await read();
  expect(hidden).toMatchObject({items:[],deletedSlots:[]});
  expect(() => apply({...input,reviewId:"blocked",expectedSnapshotVersion:hidden.snapshotVersion,
    source:{visitId:3,batchId:3,version:1},items:[{...slot,operation:"update",expectedVersion:2,value:"覆盖"}]}))
    .toThrow(/无法访问/);
});
