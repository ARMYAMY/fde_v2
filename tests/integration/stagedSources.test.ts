import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import * as relations from "@db/relations";
import { stagedSources } from "@db/repositories/knowledge-pack/stagedSources";
import { materialStore } from "../../api/application/knowledge-pack/stage";
import { assembleMaterials } from "../../api/application/knowledge-pack/materials";

const directory = join(process.env.FDE_TEST_ROOT!,"private-381");
const sqlite = new Database(":memory:");
const db = drizzle(sqlite,{schema:{...schema,...relations}});
const actor = {id:1,role:"user"};
beforeAll(async()=>{
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({...schema,stagedSources});
  for (const sql of await generateSQLiteMigration(empty,current)) sqlite.exec(sql);
  for (const id of [1,2]) db.insert(schema.users).values({id,username:"user"+id,passwordHash:"fixture",
    status:"approved",role:"user",tokenVersion:0}).run();
},30000);
afterAll(()=>sqlite.close());

it("reopens immutable bytes by operation, isolates users and separates originals",async()=>{
  const draft = randomUUID();
  let allowed = true;
  const policy = {directory,expiresAt:Date.now()+60_000,allow:()=>allowed};
  const api = materialStore(db,actor,draft,policy);
  const op = {operationId:randomUUID(),position:1,name:"资料.md"};
  const bytes = Buffer.from("甲");
  const first = await api.stage(op,bytes);
  expect(first.status).toBe("ready");
  if (!("ref" in first)) throw Error("missing reference");
  const reopened = materialStore(db,actor,draft,policy);
  expect(reopened.lookup(op.operationId)).toEqual(first);
  expect(await reopened.stage(op,bytes)).toEqual(first);
  expect(reopened.list()).toHaveLength(1);
  expect(materialStore(db,{...actor,id:2},draft,policy).lookup(op.operationId)).toBeNull();
  expect(materialStore(db,actor,randomUUID(),policy).lookup(op.operationId)).toBeNull();
  await expect(reopened.stage(op,Buffer.from("乙"))).rejects.toThrow("不同内容");
  const ref = {...first.ref,archiveOriginal:true};
  expect(assembleMaterials(actor,[ref],"adopt",null,reopened.resolve).content).toBe("甲");
  await expect(reopened.original(first.ref)).rejects.toThrow("未选择");
  expect(await reopened.original(ref)).toEqual(bytes);
  allowed = false;
  await expect(reopened.original(ref)).rejects.toThrow("无权");
  allowed = true;
  await writeFile(join(directory,ref.sourceId+".md"),"替换");
  await expect(reopened.original(ref)).rejects.toThrow("变更");
});

it("isolates a failed item and blocks expired references",async()=>{
  const api = materialStore(db,actor,randomUUID(),{directory,expiresAt:Date.now()+60_000,allow:()=>true});
  const op = {operationId:randomUUID(),position:0,name:"empty.txt"};
  expect((await api.stage(op,Buffer.from(" "))).status).toBe("failed");
  expect((await api.retry(op.operationId)).status).toBe("failed");
  db.update(stagedSources).set({expiresAt:1}).run();
  expect(api.lookup(op.operationId)?.status).toBe("expired");
  await expect(api.retry(op.operationId)).rejects.toThrow("失效");
});
