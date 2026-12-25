import { randomUUID } from "node:crypto";
import { mkdtemp,readFile,readdir } from "node:fs/promises";
import { join } from "node:path";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { afterAll, beforeAll, it, expect, vi } from "vitest";
import * as schema from "@db/schema";
import * as images from "../../db/project-risk-images-schema";
import { stagedSources } from "@db/repositories/knowledge-pack/stagedSources";
import { reviews,receipts,decisions } from "@db/repositories/knowledge-pack/reviews";
import { materialStore } from "../../api/application/knowledge-pack/stage";
import { knowledgePackRouter } from "../../api/interfaces/knowledge-pack/router";
import { downloadLibraryOriginal } from "../../api/application/project/libraryDownload";
import { getDb,getSqliteClient } from "../../api/queries/connection";
import { env } from "../../api/lib/env";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: SQLite } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new SQLite(join(process.env.FDE_TEST_ROOT!, "knowledge-joint.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, visitAiAnalysisEnabled:false,featureProjectSpace: true, featureProjectPlan: true,
    featureProjectMemoryWrite: true } };
});

const db = getDb(), sqlite = getSqliteClient();
const bytes = Buffer.from("合成资料，逐字节校验。\n");
const actor = { id: 1, role: "user" };
const originalRoot = env.projectFileRoot;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(process.env.FDE_TEST_ROOT!, "knowledge-originals-"));
  Object.assign(env, { projectFileRoot: root });
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({ ...schema, ...images,stagedSources,reviews,receipts,decisions });
  for (const sql of await generateSQLiteMigration(empty, current)) sqlite.exec(sql);
  for (const file of ["customer-visit-materials.sql","library-repositories.sql", "knowledge-project-attachments.sql"])
    sqlite.exec(await readFile(join("db/bootstrap", file), "utf8"));
  db.insert(schema.users).values([1, 2, 3].map(id => ({
    id, username: "synthetic" + id, passwordHash: "no-login", status: "approved",
  }))).run();
  db.insert(schema.customerGroups).values({ id: 41, name: "合成客户", normalizedName: "synthetic" }).run();
  db.insert(schema.customerMasterProfiles).values({ customerGroupId: 41, initialFollowerUserId: 1 }).run();
}, 30000);
afterAll(()=>{Object.assign(env,{projectFileRoot:originalRoot});sqlite.close();});

it("binds #386 files to #390 in the joint transaction and recovers a lost response",async()=>{
  const draftId=randomUUID();
  const directory=await mkdtemp(join(process.env.FDE_TEST_ROOT!,"joint-stage-"));
  let enabled=true;
  const router=knowledgePackRouter(false,{
    current:()=>({draftId,canArchive:true}),
    open:(user,id)=>materialStore(db,user,id,{directory,expiresAt:Date.now()+120000,
      allow:()=>enabled && user.id===1 && id===draftId}),
  });
  const context={user:{...actor,username:"synthetic1",displayName:null},
    req:new Request("http://fixture.invalid"),resHeaders:new Headers()};
  const api=router.createCaller(context);
  expect(await knowledgePackRouter(false).createCaller(context).currentDraft()).toBeNull();
  expect(await api.currentDraft()).toMatchObject({draftId});
  async function upload(name:string,data:Buffer,position:number) {
    const row=await api.materials.stage({draftId,operationId:randomUUID(),name,position,data:data.toString("base64")});
    if (row.status!=="ready" || !("ref" in row)) throw Error("missing ready source");
    return row.ref;
  }
  const original=await upload("交付.txt",bytes,0);
  const evidence=await upload("仅引用.txt",Buffer.from("补充正文"),1);
  const refs=[evidence,{...original,archiveOriginal:true}];
  const {content,contentDigest}=await api.materials.analyze({draftId,refs});
  expect(content).toBe("补充正文\n\n"+bytes.toString());
  const input={requestId:randomUUID(),materials:{draftId,refs,contentDigest},
    visit:{slug:"ignored",name:"联合新客户",data:{customer_summary:"联合核对"}},
    project:{target:{kind:"new" as const,name:"原件联合项目"},changes:{}}};
  await expect(api.adopt({...input,materials:{...input.materials,refs:refs.slice().reverse()}})).rejects.toThrow();
  await expect(api.adopt({...input,project:{...input.project,sourceText:"伪造正文"}})).rejects.toMatchObject({code:"BAD_REQUEST"});
  enabled=false;
  await expect(api.adopt(input)).rejects.toThrow();
  enabled=true;
  const beforeReceipt=vi.fn(()=>1);
  sqlite.function("mark_receipt",beforeReceipt);
  sqlite.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON knowledge_adoption_receipts BEGIN SELECT mark_receipt(); SELECT RAISE(ABORT,'late failure'); END;");
  await expect(api.adopt(input)).rejects.toThrow();
  expect(beforeReceipt).toHaveBeenCalledOnce();
  expect(db.select().from(schema.projects).all()).toHaveLength(0);
  expect(db.select().from(schema.customers).all()).toHaveLength(0);
  expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(0);
  const reserved=sqlite.prepare("SELECT project_id AS id FROM knowledge_project_reservations").get() as {id:number};
  expect(await readdir(join(root,String(reserved.id)))).toEqual([]);
  expect(await api.materials.list({draftId})).toHaveLength(2);
  sqlite.exec("DROP TRIGGER fail_receipt");
  const saved=await api.adopt(input);
  expect(saved.projectId).toBe(reserved.id);
  const documents=db.select().from(schema.sourceDocuments).all();
  expect(documents).toHaveLength(1);
  expect((await downloadLibraryOriginal(documents[0].id,root,async()=>actor)).bytes).toEqual(bytes);
  expect(saved.itemRefs).toMatchObject([{kind:"source_document",id:documents[0].id}]);
  enabled=false;
  const next=router.createCaller(context);
  expect(await next.adopt(input)).toMatchObject({replay:true,projectId:saved.projectId,visitId:saved.visitId});
  await expect(next.adopt({...input,project:{...input.project,changes:{objective:"改动"}}})).rejects.toMatchObject({code:"CONFLICT"});
  expect(await next.getReceipt({requestId:input.requestId})).toMatchObject({itemRefs:saved.itemRefs});
  expect(db.select().from(schema.customers).all()).toHaveLength(1);
  expect(db.select().from(receipts).all()).toHaveLength(1);
  enabled=true;
  const [project]=await api.projects();
  const second={requestId:randomUUID(),customerGroupId:saved.customerGroupId,
    materials:{draftId,refs,contentDigest},
    project:{target:{kind:"existing" as const,id:project.id,version:project.version},changes:{}}};
  const reused=await api.adopt(second);
  expect(reused.visitId).toBeNull();
  expect(reused.itemRefs).toMatchObject([{kind:"source_document",id:documents[0].id}]);
  expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(1);
  expect(db.select().from(schema.customers).all()).toHaveLength(1);
  db.update(schema.projects).set({ownerUserId:2}).run();
  await expect(next.adopt(input)).rejects.toMatchObject({code:"FORBIDDEN"});
});
