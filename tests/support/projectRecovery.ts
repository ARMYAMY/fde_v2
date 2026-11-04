/** Test-only rehearsal of the shipped DB backup + immutable project-file runbook. */
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import Database from "better-sqlite3";
import {z} from "zod";

const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const fileSchema=z.object({sourceId:z.number().int().positive(),projectId:z.number().int().positive(),key:z.string(),bytes:z.number().int().positive().max(10*1024*1024),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const manifestSchema=z.object({version:z.literal(1),databaseSha256:z.string().regex(/^[a-f0-9]{64}$/),files:z.array(fileSchema).max(1000)}).strict();
type FileRecord=z.infer<typeof fileSchema>;
function insideRun(filename:string){
  const root=path.resolve(process.env.FDE_TEST_ROOT!);
  const resolved=path.resolve(filename);
  if(!path.isAbsolute(filename) || !resolved.startsWith(root+path.sep))throw Error("Recovery path is outside this fixture run");
  let current=resolved;
  while(current!==root){if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error("Recovery paths cannot contain symlinks");current=path.dirname(current);}
  return resolved;
}
function readRegular(filename:string,maxBytes:number){
  insideRun(filename);
  const fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const before=fs.fstatSync(fd);
    if(!before.isFile()||before.nlink!==1||before.size>maxBytes)throw Error("Unsafe recovery file");
    const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);
    if(bytes.length!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error("Recovery file changed while reading");
    return bytes;
  }finally{fs.closeSync(fd);}
}
function filePath(root:string,record:FileRecord){
  if(!/^[1-9]\d*\/[A-Za-z0-9][A-Za-z0-9._-]*\.(pdf|docx|xlsx|xls|png|jpe?g|webp)$/.test(record.key)||!record.key.startsWith(record.projectId+"/"))throw Error("Unsafe or cross-project storage key");
  return insideRun(path.join(root,record.key));
}
function records(database:string):FileRecord[]{
  const db=new Database(insideRun(database),{readonly:true,fileMustExist:true});
  try{
    if(db.pragma("quick_check",{simple:true})!=="ok"||(db.pragma("foreign_key_check") as unknown[]).length)throw Error("Restored database integrity failed");
    const rows=db.prepare("SELECT id AS sourceId,project_id AS projectId,storage_key AS key,file_size AS bytes,file_sha256 AS sha256 FROM source_documents WHERE storage_key IS NOT NULL ORDER BY id").all();
    return rows.map(row=>fileSchema.parse(row));
  }finally{db.close();}
}
function checkedFile(root:string,record:FileRecord){
  const data=readRegular(filePath(root,record),10*1024*1024);
  if(data.length!==record.bytes||digest(data)!==record.sha256)throw Error("Project file hash or size mismatch");
  return data;
}
export function createRecoveryBundle(input:{sourceDatabase:string;sourceFiles:string;bundle:string;backupTool:string;afterDatabaseBackup?:()=>void}){
  insideRun(input.sourceDatabase);insideRun(input.sourceFiles);insideRun(input.bundle);
  fs.mkdirSync(input.bundle);
  const database=path.join(input.bundle,"database.sqlite");
  const backup=spawnSync(process.execPath,[input.backupTool],{env:{...process.env,SOURCE_DATABASE_PATH:input.sourceDatabase,BACKUP_DATABASE_PATH:database},encoding:"utf8",timeout:30_000,maxBuffer:1024*1024});
  if(backup.error||backup.status!==0)throw Error("Shipped online database backup failed");
  input.afterDatabaseBackup?.();
  const files=records(database),target=path.join(input.bundle,"files");fs.mkdirSync(target);
  for(const record of files){
    const bytes=checkedFile(input.sourceFiles,record),destination=filePath(target,record);
    fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,bytes,{flag:"wx"});
  }
  const manifest=manifestSchema.parse({version:1,databaseSha256:digest(readRegular(database,128*1024*1024)),files});
  fs.writeFileSync(path.join(input.bundle,"manifest.json"),JSON.stringify(manifest),{flag:"wx"});
  return manifest;
}
export function verifyRecoveryBundle(bundle:string){
  insideRun(bundle);
  const manifest=manifestSchema.parse(JSON.parse(readRegular(path.join(bundle,"manifest.json"),2*1024*1024).toString("utf8")));
  const database=path.join(bundle,"database.sqlite");
  if(digest(readRegular(database,128*1024*1024))!==manifest.databaseSha256)throw Error("Database backup hash mismatch");
  if(JSON.stringify(records(database))!==JSON.stringify(manifest.files))throw Error("File inventory does not match the database snapshot");
  for(const file of manifest.files)checkedFile(path.join(bundle,"files"),file);
  return manifest;
}
export function restoreRecoveryBundle(bundle:string,destination:string){
  insideRun(destination);
  const manifest=verifyRecoveryBundle(bundle); // Never create a usable target before validating the pair.
  fs.mkdirSync(destination);
  const database=path.join(destination,"fixture.sqlite"),files=path.join(destination,"files");fs.mkdirSync(files);
  const bytes=readRegular(path.join(bundle,"database.sqlite"),128*1024*1024);
  if(digest(bytes)!==manifest.databaseSha256)throw Error("Database changed during restore");
  fs.writeFileSync(database,bytes,{flag:"wx"});
  for(const record of manifest.files){
    const data=checkedFile(path.join(bundle,"files"),record),target=filePath(files,record);
    fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,data,{flag:"wx"});
  }
  if(JSON.stringify(records(database))!==JSON.stringify(manifest.files))throw Error("Restored file inventory changed");
  for(const record of manifest.files)checkedFile(files,record);
  fs.writeFileSync(path.join(destination,"recovery-complete.json"),JSON.stringify({version:1,databaseSha256:manifest.databaseSha256,fileCount:manifest.files.length}),{flag:"wx"});
  return {database,files,manifest};
}
