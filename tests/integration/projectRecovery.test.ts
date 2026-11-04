import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {fork} from "node:child_process";
import Database from "better-sqlite3";
import {drizzle} from "drizzle-orm/better-sqlite3";
import {generateSQLiteDrizzleJson,generateSQLiteMigration} from "drizzle-kit/api";
import {build} from "esbuild";
import {beforeAll,afterEach,describe,it,expect} from "vitest";
import * as schema from "@db/schema";
import {createRecoveryBundle,verifyRecoveryBundle,restoreRecoveryBundle} from "../support/projectRecovery";

const root=path.join(process.env.FDE_TEST_ROOT!,"joint-recovery");
const tool=path.join(root,"tools/backup.mjs"),actorBinary=path.join(root,"tools/actor.mjs");
let statements:string[];const connections=new Set<Database.Database>();
beforeAll(async()=>{
  fs.mkdirSync(root,{recursive:true});
  statements=await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema));
  await build({entryPoints:["db/backup-sqlite.ts"],outfile:tool,bundle:true,packages:"external",platform:"node",format:"esm"});
  await build({entryPoints:["tests/support/concurrentActor.ts"],outfile:actorBinary,bundle:true,packages:"external",platform:"node",format:"esm",alias:{"@db":path.resolve("db"),"@contracts":path.resolve("contracts")}});
},30_000);
afterEach(()=>{for(const c of connections)c.close();connections.clear();});
const bytes=Buffer.from([0x89,0x50,0x4e,0x47,1,2,3,4]);
const sha=(data:Uint8Array)=>createHash("sha256").update(data).digest("hex");
function fixture(){
  const directory=path.join(root,randomUUID());fs.mkdirSync(directory);
  const files=path.join(directory,"source-files");fs.mkdirSync(files);
  const database=path.join(directory,"source.sqlite"),sqlite=new Database(database);connections.add(sqlite);
  sqlite.pragma("journal_mode=WAL");sqlite.pragma("wal_autocheckpoint=0");sqlite.pragma("foreign_keys=ON");
  for(const sql of statements)sqlite.exec(sql);
  const db=drizzle(sqlite,{schema});
  for(const [id,status] of [[1,"approved"],[2,"approved"],[3,"disabled"]] as const)db.insert(schema.users).values({id,username:`fixture-${id}`,passwordHash:"fixture-no-login",status}).run();
  db.insert(schema.customerGroups).values({id:1,name:"Synthetic recovery customer",normalizedName:"synthetic"}).run();
  db.insert(schema.projects).values({id:1,code:"RECOVERY-001",name:"Synthetic recovery project",ownerUserId:1,customerGroupId:1,version:4,memoryRevision:7}).run();
  db.insert(schema.projectMembers).values({projectId:1,userId:1,role:"owner",createdBy:1}).run();
  function addFile(id:number,archived=false){
    const content=Buffer.concat([bytes,Buffer.from(String(id))]),key=`1/${randomUUID()}.png`;
    fs.mkdirSync(path.join(files,"1"),{recursive:true});fs.writeFileSync(path.join(files,key),content,{flag:"wx"});
    db.insert(schema.sourceDocuments).values({id,projectId:1,customerGroupId:1,title:`Synthetic file ${id}`,sourceType:"file",storageKey:key,fileSize:content.length,fileSha256:sha(content),mimeType:"image/png",originalFileName:`fixture-${id}.png`,archivedAt:archived?new Date():null,createdBy:1,occurredAt:new Date()}).run();
    return {id,key,content};
  }
  const current=addFile(1),archived=addFile(2,true);
  db.insert(schema.sourceDocuments).values({id:3,projectId:1,customerGroupId:1,title:"Synthetic protected notes",sourceType:"meeting",contentText:"Protected synthetic meeting text",summary:"Public synthetic summary",createdBy:1,occurredAt:new Date()}).run();
  db.insert(schema.requirements).values({projectId:1,code:"REQ-001",title:"Preserve confirmed requirement",status:"confirmed",createdBy:1}).run();
  const bundle=path.join(directory,"bundle");
  const backup=(afterDatabaseBackup?:()=>void)=>createRecoveryBundle({sourceDatabase:database,sourceFiles:files,bundle,backupTool:tool,afterDatabaseBackup});
  return {directory,database,files,sqlite,db,current,archived,bundle,backup,addFile};
}
function restoredTarget(directory:string){const p=path.join(directory,".local/test-runs");fs.mkdirSync(p,{recursive:true});return path.join(p,randomUUID());}
async function inspectRestored(database:string,files:string,workspace:string){
  const target=path.dirname(database),runId=path.basename(target);
  fs.mkdirSync(path.join(target,"tmp"));
  fs.writeFileSync(path.join(target,"run.json"),JSON.stringify({runId,purpose:"fde-test-fixtures-only"}),{flag:"wx"});
  fs.writeFileSync(path.join(target,"test.env"),"# FDE fixture environment only",{flag:"wx"});
  const env={PATH:"/usr/local/bin:/usr/bin:/bin",HOME:target,NODE_ENV:"test",APP_SECRET:"test-only-restored-access-explicit-secret-123456789",FDE_TEST_RUN_ID:runId,FDE_TEST_ROOT:target,DATABASE_PATH:database,PROJECT_FILE_ROOT:files,DOTENV_CONFIG_PATH:path.join(target,"test.env"),TEMP:path.join(target,"tmp"),TMP:path.join(target,"tmp"),LLM_MOCK:"1",LLM_BASE_URL:"http://127.0.0.1:1",GITHUB_API_BASE_URL:"http://127.0.0.1:1",FEATURE_PROJECT_SPACE:"true",FEATURE_PROJECT_MEMORY_WRITE:"true",VISIT_AI_ANALYSIS_ENABLED:"false",FEATURE_PROJECT_MEMORY_WORKER:"false",FEATURE_PROJECT_MEMORY_SEARCH:"false",FEATURE_PROJECT_GITHUB_SYNC:"false"};
  const child=fork(actorBinary,[JSON.stringify({operation:"restore_read"})],{cwd:workspace,env,execArgv:[],stdio:["ignore","ignore","pipe","ipc"]});
  let stderr="";child.stderr!.on("data",data=>{stderr=(stderr+String(data)).slice(-4000);});
  try{return await new Promise<Record<string,unknown>>((resolve,reject)=>{
    let completed=false;
    const timer=setTimeout(()=>reject(Error("Restored HTTP actor timed out: "+stderr)),20_000);
    child.on("message",(message:unknown)=>{
      const m=message as {kind:string;value:{ok:boolean;value:Record<string,unknown>;message?:string}};
      if(m.kind==="ready")child.send("go");
      if(m.kind==="result"){completed=true;clearTimeout(timer);if(m.value.ok)resolve(m.value.value);else reject(Error(m.value.message));}
    });
    child.once("error",e=>{clearTimeout(timer);reject(e);});
    child.once("exit",code=>{clearTimeout(timer);if(!completed||code!==0)reject(Error("Restored HTTP actor exited: "+stderr));});
  });}finally{if(child.pid&&child.exitCode===null&&child.signalCode===null){const exited=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGKILL");await exited;}}
}
function damagedCopy(f:ReturnType<typeof fixture>,name:string,omit?:string){
  const p=path.join(f.directory,name);fs.mkdirSync(p);fs.mkdirSync(path.join(p,"files"));
  for(const file of ["database.sqlite","manifest.json"])fs.copyFileSync(path.join(f.bundle,file),path.join(p,file),fs.constants.COPYFILE_EXCL);
  const manifest=JSON.parse(fs.readFileSync(path.join(p,"manifest.json"),"utf8"));
  for(const entry of manifest.files)if(entry.key!==omit){const destination=path.join(p,"files",entry.key);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(path.join(f.bundle,"files",entry.key),destination,fs.constants.COPYFILE_EXCL);}
  return p;
}
describe("SQLite and immutable project-file joint recovery",()=>{
  it("restores one snapshot including archived originals, excludes late uploads, and preserves real HTTP permissions",async()=>{
    const f=fixture(),manifest=f.backup(()=>f.addFile(4));
    expect(manifest.files.map(v=>v.sourceId)).toEqual([1,2]);
    const restored=restoreRecoveryBundle(f.bundle,restoredTarget(f.directory));
    const result=await inspectRestored(restored.database,restored.files,f.directory);
    expect(result).toMatchObject({ownerStatus:200,ownerSha256:sha(f.current.content),viewerStatus:403,disabledStatus:401,archivedStatus:404,sourceCount:2,viewerRawRedacted:true,projectVersion:4,memoryRevision:7,requirementCount:1});
    const db=new Database(restored.database,{readonly:true});
    try{expect(db.prepare("SELECT count(*) n FROM source_documents").get()).toEqual({n:3});expect(db.prepare("SELECT status FROM users WHERE id=3").get()).toEqual({status:"disabled"});}finally{db.close();}
    expect(fs.readFileSync(path.join(restored.files,f.archived.key))).toEqual(f.archived.content);
    expect(f.db.select().from(schema.sourceDocuments).all()).toHaveLength(4);
  },40_000);
  it("rejects a missing original instead of reporting a database-only restore as complete",()=>{
    const f=fixture();f.backup();const broken=damagedCopy(f,"missing-file",f.current.key),target=restoredTarget(f.directory);
    expect(()=>restoreRecoveryBundle(broken,target)).toThrow();expect(fs.existsSync(target)).toBe(false);
  });
  it("rejects an altered original even when a database still passes quick_check",()=>{
    const f=fixture();f.backup();const broken=damagedCopy(f,"corrupt-file");fs.writeFileSync(path.join(broken,"files",f.current.key),"corrupted synthetic input");
    expect(()=>verifyRecoveryBundle(broken)).toThrow(/hash|size/);expect(fs.readFileSync(path.join(f.files,f.current.key))).toEqual(f.current.content);
  });
  it("rejects a modified database and a misleading manifest independently",()=>{
    const f=fixture();f.backup();const broken=damagedCopy(f,"corrupt-db");fs.appendFileSync(path.join(broken,"database.sqlite"),"unexpected bytes");
    expect(()=>verifyRecoveryBundle(broken)).toThrow("Database backup hash mismatch");
    const manifestCopy=damagedCopy(f,"corrupt-manifest"),file=path.join(manifestCopy,"manifest.json"),data=JSON.parse(fs.readFileSync(file,"utf8"));data.files[0].projectId=2;fs.writeFileSync(file,JSON.stringify(data));
    expect(()=>verifyRecoveryBundle(manifestCopy)).toThrow("inventory");
  });
  it("refuses overwrite of an existing backup or restored workspace",()=>{
    const f=fixture();f.backup();const before=fs.readFileSync(path.join(f.bundle,"database.sqlite"));expect(()=>f.backup()).toThrow();expect(fs.readFileSync(path.join(f.bundle,"database.sqlite"))).toEqual(before);
    const target=restoredTarget(f.directory);restoreRecoveryBundle(f.bundle,target);fs.writeFileSync(path.join(target,"manual-change.txt"),"preserve user edits");expect(()=>restoreRecoveryBundle(f.bundle,target)).toThrow();expect(fs.readFileSync(path.join(target,"manual-change.txt"),"utf8")).toBe("preserve user edits");
  });
  it("rejects symlinked and hard-linked file entries without reading unrelated files",()=>{
    const f=fixture();f.backup();const linked=damagedCopy(f,"symlink-file",f.current.key),target=path.join(linked,"files",f.current.key);fs.mkdirSync(path.dirname(target),{recursive:true});fs.symlinkSync(path.join(f.files,f.current.key),target);
    expect(()=>verifyRecoveryBundle(linked)).toThrow(/symlink/);
    const hard=damagedCopy(f,"hardlink-file",f.current.key),hardPath=path.join(hard,"files",f.current.key);fs.mkdirSync(path.dirname(hardPath),{recursive:true});fs.linkSync(path.join(f.files,f.current.key),hardPath);
    expect(()=>verifyRecoveryBundle(hard)).toThrow("Unsafe recovery file");
  });
  it("refuses to finish a bundle when a referenced immutable source no longer matches its hash",()=>{
    const f=fixture();fs.writeFileSync(path.join(f.files,f.current.key),"unexpected modification");expect(()=>f.backup()).toThrow(/hash|size/);expect(fs.existsSync(path.join(f.bundle,"manifest.json"))).toBe(false);
  });
  it.each(["../escape.png","/etc/passwd","2/other-project.png"])("rejects an unsafe database storage key before copying any referenced bytes",key=>{
    const f=fixture();f.sqlite.prepare("UPDATE source_documents SET storage_key=? WHERE id=1").run(key);
    expect(()=>f.backup()).toThrow("Unsafe or cross-project storage key");
    expect(fs.existsSync(path.join(f.bundle,"manifest.json"))).toBe(false);
  });
});
