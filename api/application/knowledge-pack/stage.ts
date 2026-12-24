import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { confirmText, uploadName, type OriginalRef } from "@contracts/knowledgeMaterials";
import { MAX_VISIT_MATERIAL_LENGTH } from "@contracts/visitMaterials";
import { users } from "@db/schema";
import { draftSources, finishUpload, stagedSources, uploadOperation,
  type StagedRow } from "@db/repositories/knowledge-pack/stagedSources";
import type { AppDatabase, AppTransaction } from "../../queries/connection";
import type { CustomerActor } from "../../services/customerPolicy";
import { DOCUMENT_PARSE_TIMEOUT_MS, MAX_DOCUMENT_BYTES } from "../../services/documentParserConstants";
import { materialDigest } from "./materials";
import { parseMaterial } from "./parseMaterial";

const upload = z.object({
  operationId:z.string().uuid(),name:uploadName,
  position:z.number().int().min(0).max(29),
}).strict();
type Purpose = "upload"|"parse"|"preview"|"analyze"|"adopt"|"archive";
type Policy = {
  // Private server configuration only. No lifetime or path comes from an upload.
  directory:string; expiresAt:number;
  allow:(tx:AppTransaction,actor:CustomerActor,draftId:string,purpose:Purpose)=>boolean;
};
type Metadata = Omit<StagedRow,"content"|"locators">;
function reference(row:Metadata):OriginalRef {
  return {kind:"staged",sourceId:row.sourceId,version:row.version,digest:row.digest,archiveOriginal:false};
}
function publicRow(row:Metadata) {
  const meta = {name:row.name,operationId:row.operationId,position:row.position,expiresAt:row.expiresAt};
  if (row.expiresAt <= Date.now()) return {...meta,status:"expired" as const};
  return {...meta,status:row.status,ref:reference(row),reviewRequired:row.reviewRequired};
}
function check(row:StagedRow|undefined,draftId:string) {
  if (!row || row.draftId !== draftId || row.expiresAt <= Date.now()) throw Error("材料失效，请重新选择");
  return row;
}

function retryable(row:StagedRow) {
  return row.status === "failed" || (row.status === "pending" &&
    Date.now()-row.startedAt >= DOCUMENT_PARSE_TIMEOUT_MS+60_000);
}

export function materialStore(db:AppDatabase,actor:CustomerActor,draftId:string,policy:Policy) {
  z.string().uuid().parse(draftId);
  if (!isAbsolute(policy.directory) || !Number.isSafeInteger(policy.expiresAt)) throw Error("暂存策略未配置");
  function authorize(tx:AppTransaction,purpose:Purpose) {
    const user = tx.select({role:users.role,status:users.status}).from(users).where(eq(users.id,actor.id)).get();
    if (!user || user.status !== "approved" || user.role !== actor.role ||
        policy.allow(tx,actor,draftId,purpose) !== true) throw Error("无权使用该草稿材料");
  }
  function file(row:StagedRow) {
    return join(policy.directory,z.string().uuid().parse(row.sourceId)+extname(row.name).toLowerCase());
  }
  function resolveIn(tx:AppTransaction,ref:OriginalRef,purpose:Purpose) {
    authorize(tx,purpose);
    const t = stagedSources;
    const row = check(tx.select().from(t).where(and(eq(t.actorId,actor.id),eq(t.sourceId,ref.sourceId),
      eq(t.version,ref.version))).get(),draftId);
    if (row.digest !== ref.digest || row.status !== "ready" || !row.content) throw Error("材料需要重新核对");
    if (row.reviewRequired && purpose !== "preview") throw Error("请先核对识别正文");
    if (ref.archiveOriginal) authorize(tx,"archive");
    return {...ref,content:row.content,expiresAt:row.expiresAt,status:"ready" as const,
      canArchive:policy.allow(tx,actor,draftId,"archive") === true,locators:row.locators,
      reviewRequired:row.reviewRequired};
  }
  async function processSource(row:StagedRow,bytes?:Buffer) {
    const open = async () => db.transaction(tx=>{
      authorize(tx,"parse");
      const current = check(uploadOperation(tx,actor.id,row.operationId),draftId);
      if (current.attempt !== row.attempt || current.status !== "pending") throw Error("处理已失效");
      return file(current);
    });
    try {
      const path = await open();
      if (bytes) {
        await mkdir(policy.directory,{recursive:true,mode:0o700});
        // Publish only complete bytes. A late attempt may never truncate the live file.
        const temporary = path+"."+row.attempt+".part";
        await writeFile(temporary,bytes,{flag:"wx",mode:0o600});
        await open();
        await rename(temporary,path);
      }
      const parsed = await parseMaterial(actor,reference(row),open);
      return db.transaction(tx=>{
        authorize(tx,"parse");
        check(row,draftId);
        return publicRow(finishUpload(tx,row,parsed));
      },{behavior:"immediate"});
    } catch {
      return db.transaction(tx=>{
        authorize(tx,"preview");
        return publicRow(finishUpload(tx,row,null));
      },{behavior:"immediate"});
    }
  }
  function claim(tx:AppTransaction,prior:StagedRow) {
    const t = stagedSources;
    return tx.update(t).set({attempt:randomUUID(),startedAt:Date.now(),status:"pending"})
      .where(and(eq(t.actorId,actor.id),eq(t.operationId,prior.operationId),
        eq(t.attempt,prior.attempt))).returning().get();
  }
  return {
    async stage(raw:z.infer<typeof upload>,input:Uint8Array) {
      const metadata = upload.parse(raw);
      const ext = extname(metadata.name).toLowerCase();
      const plain = [".txt",".md"].includes(ext);
      if (!plain && ![".pdf",".docx",".pptx",".xls",".xlsx",".png",".jpg",".jpeg",".webp"].includes(ext))
        throw Error("暂不支持该格式");
      if (!input.byteLength || input.byteLength > (plain ? MAX_VISIT_MATERIAL_LENGTH : MAX_DOCUMENT_BYTES))
        throw Error("材料为空或超过大小限制");
      const bytes = Buffer.from(input);
      const digest = materialDigest(bytes);
      const result = db.transaction(tx=>{
        authorize(tx,"upload");
        const prior = uploadOperation(tx,actor.id,metadata.operationId);
        if (prior) {
          check(prior,draftId);
          if (prior.name !== metadata.name || prior.position !== metadata.position || prior.digest !== digest)
            throw Error("上传编号已用于不同内容");
          if (retryable(prior)) authorize(tx,"parse");
          return {row:prior,replay:true};
        }
        if (policy.expiresAt <= Date.now()) throw Error("暂存期限已过");
        if (draftSources(tx,actor.id,draftId).length >= 30) throw Error("本批已达到材料数量上限");
        const row = tx.insert(stagedSources).values({...metadata,draftId,actorId:actor.id,sourceId:randomUUID(),
          version:1,digest,expiresAt:policy.expiresAt,status:"pending",reviewRequired:false,
          attempt:randomUUID(),startedAt:Date.now()}).returning().get();
        return {row,replay:false};
      },{behavior:"immediate"});
      if (!result.replay) return processSource(result.row,bytes);
      const prior = result.row;
      if (!retryable(prior)) return publicRow(prior);
      // A parser failure on intact bytes still requires an explicit parse retry.
      let intact = false;
      try {
        intact = materialDigest(await readFile(file(prior))) === digest;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const repair = db.transaction(tx=>{
        authorize(tx,"upload");
        const current = check(uploadOperation(tx,actor.id,metadata.operationId),draftId);
        if (current.attempt !== prior.attempt || !retryable(current) ||
          (intact && current.status === "failed")) return {row:current,start:false};
        authorize(tx,"parse");
        const row = claim(tx,current);
        if (!row) throw Error("材料处理状态已变化，请刷新");
        return {row,start:true};
      },{behavior:"immediate"});
      return repair.start ? processSource(repair.row,intact ? undefined : bytes) : publicRow(repair.row);
    },
    list:()=>db.transaction(tx=>{
      authorize(tx,"preview");
      return draftSources(tx,actor.id,draftId).map(publicRow);
    }),
    lookup:(operationId:string)=>db.transaction(tx=>{
      authorize(tx,"preview");
      const row = uploadOperation(tx,actor.id,operationId);
      return row?.draftId === draftId ? publicRow(row) : null;
    }),
    async retry(operationId:string) {
      const row = db.transaction(tx=>{
        authorize(tx,"parse");
        const prior = check(uploadOperation(tx,actor.id,operationId),draftId);
        return retryable(prior) ? claim(tx,prior) : null;
      },{behavior:"immediate"});
      if (!row) throw Error("材料已就绪或正在处理，请刷新");
      return processSource(row);
    },
    confirm(raw:z.infer<typeof confirmText>) {
      const input = confirmText.parse(raw);
      return db.transaction(tx=>{
        authorize(tx,"preview");
        authorize(tx,"upload");
        const row = check(uploadOperation(tx,actor.id,input.operationId),draftId);
        if (row.status !== "ready" || !row.content || row.sourceId !== input.sourceId ||
          row.version !== input.version || row.digest !== input.digest ||
          materialDigest(row.content) !== input.contentDigest) throw Error("识别正文已变化，请重新核对");
        if (!row.reviewRequired) return publicRow(row);
        const t = stagedSources;
        return publicRow(tx.update(t).set({reviewRequired:false})
          .where(and(eq(t.actorId,actor.id),eq(t.operationId,row.operationId))).returning().get());
      },{behavior:"immediate"});
    },
    resolveIn,
    resolve:(user:CustomerActor,ref:OriginalRef,purpose:"preview"|"analyze"|"adopt")=>{
      if (user.id !== actor.id || user.role !== actor.role) return null;
      return db.transaction(tx=>resolveIn(tx,ref,purpose));
    },
    async original(ref:OriginalRef) {
      if (!ref.archiveOriginal) throw Error("未选择保存原件");
      const path = db.transaction(tx=>{
        resolveIn(tx,ref,"archive");
        const t = stagedSources;
        return file(check(tx.select().from(t).where(and(eq(t.sourceId,ref.sourceId),
          eq(t.version,ref.version))).get(),draftId));
      });
      const bytes = await readFile(path);
      if (materialDigest(bytes) !== ref.digest) throw Error("原件已变更");
      db.transaction(tx=>resolveIn(tx,ref,"archive"));
      return bytes;
    },
  };
}
