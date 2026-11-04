import {beforeAll,beforeEach,afterEach,afterAll,describe,it,expect,vi} from "vitest";
import {generateSQLiteDrizzleJson,generateSQLiteMigration} from "drizzle-kit/api";
import {eq} from "drizzle-orm";
import * as schema from "@db/schema";
import {INVALID_PDF_CODE,INVALID_PDF_MESSAGE} from "@contracts/documentParsing";
vi.mock("../../api/queries/connection",async importOriginal=>{
  const original=await importOriginal<typeof import("../../api/queries/connection")>();
  const {default:Database}=await import("better-sqlite3");const {drizzle}=await import("drizzle-orm/better-sqlite3");
  const sqlite=new Database(":memory:");sqlite.pragma("foreign_keys=ON");
  const db=drizzle(sqlite,{schema:await import("@db/schema")});return {...original,getDb:()=>db,getSqliteClient:()=>sqlite};
});
vi.mock("../../api/lib/env",async importOriginal=>{
  const original=await importOriginal<typeof import("../../api/lib/env")>();
  return {...original,env:{...original.env,featureProjectSpace:true,featureProjectDocumentParse:true,featureProjectMemoryAi:true,featureProjectAiOrganizer:true,projectMemoryAiAudience:"owners"}};
});
import {getDb,getSqliteClient} from "../../api/queries/connection";
import {appRouter} from "../../api/router";
import {handleDocumentParseJob,handleProjectOrganizeJob,PARSER_VERSION} from "../../api/services/projectMemoryAi";
import * as parser from "../../api/services/documentParserProcess";
import * as llm from "../../api/lib/llm";
import {enqueueBackgroundJob} from "../../api/services/backgroundJobs";
import {processJobBatch} from "../../api/services/workspaceWorker";
const db=getDb(),sqlite=getSqliteClient();
beforeAll(async()=>{for(const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema)))sqlite.exec(sql);},30_000);
beforeEach(()=>sqlite.exec("SAVEPOINT document_failure"));
afterEach(()=>{vi.restoreAllMocks();sqlite.exec("ROLLBACK TO document_failure; RELEASE document_failure");});
afterAll(()=>sqlite.close());
function fixture(errorCode?:string){
  const owner=db.insert(schema.users).values({username:"fixture-owner",status:"approved",passwordHash:"fixture-no-login"}).returning().get();
  const group=db.insert(schema.customerGroups).values({name:"Synthetic customer",normalizedName:"synthetic"}).returning().get();
  const project=db.insert(schema.projects).values({code:"TEST-FAILURE-001",name:"Synthetic project",customerGroupId:group.id,ownerUserId:owner.id}).returning().get();
  db.insert(schema.projectMembers).values({projectId:project.id,userId:owner.id,role:"owner",createdBy:owner.id}).run();
  const source=db.insert(schema.sourceDocuments).values({projectId:project.id,customerGroupId:group.id,title:"Synthetic PDF",sourceType:"other",mimeType:"application/pdf",storageKey:"fixture.pdf",fileSha256:"fixture-hash",createdBy:owner.id,occurredAt:new Date()}).returning().get();
  const extraction=db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:source.id,parserType:"detecting",parserVersion:PARSER_VERSION,fileSha256:"fixture-hash",status:errorCode?"failed":"pending",errorCode:errorCode??null,errorMessage:errorCode??null}).returning().get();
  const api=appRouter.createCaller({user:{id:owner.id,role:"user",username:owner.username,displayName:null},req:new Request("http://fixture.invalid"),resHeaders:new Headers()});
  const run=()=>db.insert(schema.projectAiRuns).values({projectId:project.id,sourceScopeJson:[source.id],inputHash:"fixture",model:"fixture",promptVersion:"fixture",baseMemoryRevision:0,createdBy:owner.id}).returning().get();
  return {source,extraction,project,api,run};
}
describe("persistent invalid-document handling",()=>{
  it("stores an actionable input error and stops automatic retries after one failed attempt",async()=>{
    const f=fixture(),parse=vi.spyOn(parser,"parseInChildProcess").mockRejectedValue(Error("Invalid PDF structure."));
    const model=vi.spyOn(llm,"chatJson");
    await enqueueBackgroundJob({jobType:"document_parse",businessKey:"fixture-bad-file",payload:{extractionId:f.extraction.id},maxAttempts:3});
    expect(await processJobBatch({document_parse:job=>handleDocumentParseJob(job.payloadJson,async()=>true)})).toEqual({processed:0,failed:1});
    expect(db.select().from(schema.backgroundJobs).get()).toMatchObject({status:"failed",attempts:1,maxAttempts:3,lastError:INVALID_PDF_MESSAGE});
    expect(db.select().from(schema.sourceDocumentExtractions).get()).toMatchObject({status:"failed",errorCode:INVALID_PDF_CODE,errorMessage:INVALID_PDF_MESSAGE,characterCount:0});
    await processJobBatch({document_parse:job=>handleDocumentParseJob(job.payloadJson,async()=>true)});
    expect(parse).toHaveBeenCalledTimes(1);expect(model).not.toHaveBeenCalled();
    expect(db.select().from(schema.sourceDocuments).get()).toEqual(f.source);
  });
  it.each(["Invalid PDF structure.",INVALID_PDF_CODE])("explains legacy errors on read and rejects useless same-file reparse without rewriting history",async code=>{
    const f=fixture(code);const status=await f.api.projectMemory.parseStatus({sourceDocumentId:f.source.id});
    expect(status).toMatchObject({errorCode:INVALID_PDF_CODE,errorMessage:INVALID_PDF_MESSAGE});
    await expect(f.api.projectMemory.requestParse({sourceDocumentId:f.source.id})).rejects.toMatchObject({code:"BAD_REQUEST",message:INVALID_PDF_MESSAGE});
    expect(db.select().from(schema.sourceDocumentExtractions).get()).toEqual(f.extraction);
    expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(0);
  });
  it("keeps retry available for transient parser failures",async()=>{
    const f=fixture("DOCUMENT_PARSE_TIMEOUT");
    const next=await f.api.projectMemory.requestParse({sourceDocumentId:f.source.id});
    expect(next.id).not.toBe(f.extraction.id);expect(next.version).toBe(2);
    expect(db.select().from(schema.backgroundJobs).get()?.status).toBe("pending");
  });
  it("does not reuse a cached invalid result after a parser version upgrade",async()=>{
    const f=fixture(INVALID_PDF_CODE);
    db.update(schema.sourceDocumentExtractions).set({parserVersion:"old-parser"}).where(eq(schema.sourceDocumentExtractions.id,f.extraction.id)).run();
    expect((await f.api.projectMemory.requestParse({sourceDocumentId:f.source.id})).version).toBe(2);
  });
  it("marks an organize batch failed on a new parse failure without producing candidates",async()=>{
    const f=fixture(),run=f.run();vi.spyOn(parser,"parseInChildProcess").mockRejectedValue(Error("Invalid PDF structure."));
    const model=vi.spyOn(llm,"chatJson");
    await expect(handleProjectOrganizeJob({aiRunId:run.id},async()=>true)).rejects.toThrow(INVALID_PDF_MESSAGE);
    expect(db.select().from(schema.projectAiRuns).get()).toMatchObject({status:"failed",errorMessage:INVALID_PDF_MESSAGE});
    expect(db.select().from(schema.projectAiCandidates).all()).toHaveLength(0);expect(model).not.toHaveBeenCalled();
  });
  it("does not create another extraction or call the parser for a known invalid same-hash file",async()=>{
    const f=fixture("Invalid PDF structure."),run=f.run(),parse=vi.spyOn(parser,"parseInChildProcess");
    await expect(handleProjectOrganizeJob({aiRunId:run.id},async()=>true)).rejects.toThrow(INVALID_PDF_MESSAGE);
    expect(parse).not.toHaveBeenCalled();expect(db.select().from(schema.sourceDocumentExtractions).all()).toEqual([f.extraction]);
    expect(db.select().from(schema.projectAiRuns).get()?.status).toBe("failed");
  });
});
