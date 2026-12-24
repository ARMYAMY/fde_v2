import { draftTransport, resumeUpload } from "../../src/features/knowledge-pack/materialInput";
import { selectedMaterials } from "../../src/features/knowledge-pack/selectedMaterials";
import { createMaterialRouter } from "../../api/interfaces/knowledge-pack/materials";
import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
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

it.each(["missing","partial"])("repairs a %s write once under the same upload number",async(mode)=>{
  await mkdir(directory,{recursive:true});
  const blocked = join(directory,randomUUID());
  await writeFile(blocked,"not a directory");
  const draft = randomUUID();
  const policy = {directory:blocked,expiresAt:Date.now()+60_000,allow:()=>true};
  const op = {operationId:randomUUID(),position:0,name:"修复.md"};
  const bytes = Buffer.from("完整正文");
  const failed = await materialStore(db,actor,draft,policy).stage(op,bytes);
  expect(failed.status).toBe("failed");
  if (!("ref" in failed)) throw Error("missing reference");
  const api = materialStore(db,actor,draft,{...policy,directory});
  if (mode==="partial") {
    await writeFile(join(directory,failed.ref.sourceId+".md"),"半截");
    db.update(stagedSources).set({status:"pending",startedAt:0})
      .where(eq(stagedSources.operationId,op.operationId)).run();
  }
  await expect(api.stage(op,Buffer.from("不同"))).rejects.toThrow("不同内容");
  const replies = await Promise.all([api.stage(op,bytes),api.stage(op,bytes)]);
  expect(replies.some(r=>r.status==="ready")).toBe(true);
  expect(api.list()).toMatchObject([{status:"ready",ref:failed.ref}]);
  expect(await api.original({...failed.ref,archiveOriginal:true})).toEqual(bytes);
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

it("restores only authorized metadata via the protected router and never returns a path",async()=>{
  const draftId = randomUUID();
  const router = createMaterialRouter((user,id)=>materialStore(db,user,id,{
    directory,expiresAt:Date.now()+60_000,allow:()=>id===draftId && user.id===1,
  }));
  const caller = () => router.createCaller({user:{...actor,username:"user1",displayName:null},
    req:new Request("http://fixture.invalid"),resHeaders:new Headers()});
  const op = {draftId,operationId:randomUUID()};
  const staged = await caller().stage({...op,name:"说明.txt",position:0,data:Buffer.from("选中正文").toString("base64")});
  expect(await caller().lookup(op)).toEqual(staged);
  expect(JSON.stringify(await caller().list({draftId}))).not.toContain(directory);
  await expect(caller().list({draftId:randomUUID()})).rejects.toThrow();
  if (!("ref" in staged)) throw Error("missing reference");
  const result = await caller().preview({draftId,visit:null,refs:[staged.ref]});
  expect(result.content).toBe("选中正文");
  expect(result.originals).toEqual([]);
  const endpoints = {lookup:{query:caller().lookup},stage:{mutate:caller().stage},
    preview:{mutate:caller().preview},confirm:{mutate:caller().confirm},
    retry:{mutate:caller().retry},list:{query:caller().list}};
  const client = draftTransport(endpoints,draftId,true);
  const meta = {operationId:randomUUID(),position:1,name:" 附注.md "};
  const file = new File(["第二份正文"],meta.name);
  const row = await resumeUpload(client,meta,file);
  expect(await resumeUpload(client,meta)).toEqual(row);
  expect(await resumeUpload(client,meta,file)).toEqual(row);
  await expect(resumeUpload(client,meta,new File(["变化"],meta.name))).rejects.toThrow("新版本");
  expect(await client.list()).toHaveLength(2);
  await expect(resumeUpload(client,{...meta,position:0})).rejects.toThrow("不一致");
  await expect(resumeUpload(client,meta,new File(["第二份正文"],"改名.md"))).rejects.toThrow("不一致");
  if (row.status !== "ready" || row.ref.kind !== "staged") throw Error("missing upload");
  const saved = [{...row.ref,archiveOriginal:true},staged.ref];
  const restored = await client.list(saved);
  expect(restored.map(r=>[r.name,r.selected])).toEqual([["附注.md",true],["说明.txt",true]]);
  expect(restored[0]).toMatchObject({ref:saved[0]});
  await expect(client.list([row.ref,row.ref])).rejects.toThrow("重新核对");
  await expect(client.list([{...row.ref,version:2}])).rejects.toThrow("重新核对");
  const restricted = draftTransport(endpoints,draftId,false);
  await expect(restricted.list(saved)).rejects.toThrow("重新核对");
  const store = materialStore(db,actor,draftId,{directory,expiresAt:Date.now()+60_000,allow:()=>true});
  const filter = eq(stagedSources.operationId,meta.operationId);
  db.update(stagedSources).set({status:"failed"}).where(filter).run();
  await writeFile(join(directory,row.ref.sourceId+".md"),"残缺");
  expect(await resumeUpload(client,meta,file)).toEqual(row);
  db.update(stagedSources).set({reviewRequired:true}).where(filter).run();
  expect(selectedMaterials(await client.list(saved))).toBeNull();
  const ref = row.ref;
  expect(()=>store.resolve(actor,ref,"analyze")).toThrow("核对");
  expect(()=>store.resolve(actor,ref,"adopt")).toThrow("核对");
  const preview = await client.inspect(meta.operationId,ref);
  expect(preview.content).toBe("第二份正文");
  db.update(stagedSources).set({content:"不同正文"}).where(filter).run();
  await expect(preview.confirm()).rejects.toThrow("变化");
  db.update(stagedSources).set({content:preview.content}).where(filter).run();
  expect(await preview.confirm()).toMatchObject({reviewRequired:false});
  expect(store.resolve(actor,ref,"analyze")?.content).toBe(preview.content);
  expect(selectedMaterials(await client.list(saved))).toEqual(saved);
  db.update(stagedSources).set({expiresAt:1}).run();
  await expect(client.list(saved)).rejects.toThrow("重新核对");
});
