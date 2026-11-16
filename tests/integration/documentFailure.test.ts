import {beforeAll,beforeEach,afterEach,afterAll,describe,it,expect,vi} from "vitest";
import {generateSQLiteDrizzleJson,generateSQLiteMigration} from "drizzle-kit/api";
import {eq} from "drizzle-orm";
import * as schema from "@db/schema";
import fs from "node:fs";
import path from "node:path";
import { buildParserWorker, workbookBytes } from "../support/excelWorkbook";
import { projectFiles } from "../../api/routes/projectFiles";
import { issueAccessToken } from "../../api/services/authToken";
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
import {handleDocumentParseJob,handleProjectOrganizeJob,candidateDedupeKey,PARSER_VERSION} from "../../api/services/projectMemoryAi";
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
  it.each([
    ["SPREADSHEET_DENIED", "无权读取"],
    ["SPREADSHEET_MISSING", "未找到"],
    ["SPREADSHEET_INVALID", "无法解析"],
    ["SPREADSHEET_CELL_LIMIT", "5 万"],
    ["SPREADSHEET_RANGE_LIMIT", "100 万"],
  ])("preserves actionable Excel failure %s without calling AI", async (code, message) => {
    const f = fixture(), run = f.run();
    db.update(schema.sourceDocuments).set({ originalFileName: "虚构表.xlsx" }).where(eq(schema.sourceDocuments.id, f.source.id)).run();
    vi.spyOn(parser, "parseInChildProcess").mockRejectedValue(new Error(code));
    const model = vi.spyOn(llm, "chatJson");
    await expect(handleProjectOrganizeJob({ aiRunId: run.id }, async () => true)).rejects.toThrow(message);
    const status = await f.api.projectMemory.parseStatus({ sourceDocumentId: f.source.id });
    expect(status).toMatchObject({ status: "failed", errorCode: code, errorMessage: expect.stringContaining(message) });
    expect((await f.api.projectMemory.aiRunStatus({aiRunId:run.id})).run.errorMessage).toContain("虚构表.xlsx");
    expect(model).not.toHaveBeenCalled();
  });
  it("retries an uploaded Excel in place and records only unambiguous workbook evidence", async () => {
    const f = fixture();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(workbookBytes("xlsx"))], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }), "虚构需求.xlsx");
    form.append("projectId", String(f.project.id));
    form.append("expectedProjectVersion", String(f.project.version));
    form.append("title", "虚构需求");
    form.append("occurredAt", new Date().toISOString());
    const response = await projectFiles.request("/upload", { method: "POST", body: form,
      headers: { Authorization: "Bearer " + await issueAccessToken(f.project.ownerUserId, 0) } });
    expect(response.status).toBe(201);
    const { item, memoryRevision } = await response.json() as {
      item: { id: number; fileSha256: string }; memoryRevision: number;
    };
    const input = { projectId: f.project.id, sourceDocumentIds: [item.id], expectedMemoryRevision: memoryRevision };
    const initial = await f.api.projectMemory.requestProjectOrganize(input);
    const legacy = "Cannot access file /private/fixture.xlsx";
    db.update(schema.projectAiRuns).set({ status: "failed", errorMessage: legacy }).where(eq(schema.projectAiRuns.id, initial.id)).run();
    db.update(schema.backgroundJobs).set({ status: "failed" }).run();
    db.insert(schema.sourceDocumentExtractions).values({ sourceDocumentId: item.id, status: "failed",
      parserType: "detecting", parserVersion: PARSER_VERSION, fileSha256: item.fileSha256, errorMessage: legacy }).run();
    expect((await f.api.projectMemory.aiRunStatus({ aiRunId: initial.id })).run.errorMessage).not.toContain("/private/");
    for (let click = 0; click < 2; click++) expect((await f.api.projectMemory.requestProjectOrganize(input)).id).toBe(initial.id);
    expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
    const directory = fs.mkdtempSync(path.join(process.env.FDE_TEST_ROOT!, "excel-retry-"));
    vi.stubEnv("PROJECT_DOCUMENT_PARSER_PATH", await buildParserWorker(directory));
    try {
      const candidate = (quote: string) => ({ type: "requirement", version: 1, title: quote, sourceDocumentId: item.id,
        evidenceQuote: quote, evidenceLocator: { kind: "text", start: 0, end: 1 }, priority: "high", customerStatement: quote, businessValue: null });
      const progress = { type: "progress_update" as const, version: 1 as const, sourceDocumentId: item.id,
        evidenceQuote: "客户要求保留编号", evidenceLocator: { kind: "text" as const, start: 0, end: 1 },
        title: "虚构工作簿进展", completedItems: "已核对编号", inProgressItems: null,
        blockers: null, nextSteps: null, occurredAt: "2026-09-17T00:00:00Z" };
      const model = vi.spyOn(llm, "chatJson").mockResolvedValue({ candidates: [
        candidate("客户要求保留编号"), candidate("重复文字"), progress,
      ] });
      await processJobBatch({ project_organize: job => handleProjectOrganizeJob(job.payloadJson, async () => true) });
      expect(model).toHaveBeenCalledTimes(1);
      expect(await f.api.projectMemory.aiRunStatus({ aiRunId: initial.id })).toMatchObject({ run: { status: "done" }, pendingCount: 2 });
      const versions = db.select().from(schema.sourceDocumentExtractions).where(eq(schema.sourceDocumentExtractions.sourceDocumentId, item.id)).all();
      expect(versions.map(v => v.status)).toEqual(["failed", "ready"]);
      const stored = db.select().from(schema.projectAiCandidates).all();
      expect(stored).toHaveLength(2);
      for (const row of stored) {
        expect(row.evidenceLocatorJson).toMatchObject({kind: "spreadsheet", sheet: "范围", range: "A2:A2",
          start: expect.any(Number), end: expect.any(Number)});
        await f.api.projectMemory.acceptAiCandidate({candidateId: row.id, expectedVersion: row.version});
      }
      const progressRow = stored.find(row => row.candidateType === "progress_update")!;
      await expect(f.api.projectMemory.acceptAiCandidate({candidateId: progressRow.id, expectedVersion: progressRow.version}))
        .rejects.toMatchObject({code: "CONFLICT"});
      expect(db.select().from(schema.projectProgressUpdates).all()).toHaveLength(1);
      expect(db.select().from(schema.requirements).get()?.title).toBe("客户要求保留编号");
      // An earlier worker persisted only the sheet and range. Confirm that original row and key.
      const locator = {kind: "spreadsheet" as const, sheet: "范围", range: "A2:A2"};
      const legacyPayload = {...progress, title: "旧格式进展", evidenceLocator: locator};
      const old = db.insert(schema.projectAiCandidates).values({projectId: f.project.id, aiRunId: initial.id,
        candidateType: "progress_update", sourceDocumentId: item.id, evidenceQuote: progress.evidenceQuote,
        evidenceLocatorJson: locator, payloadJson: legacyPayload, dedupeKey: candidateDedupeKey(f.project.id, legacyPayload)}).returning().get();
      await f.api.projectMemory.acceptAiCandidate({candidateId: old.id, expectedVersion: old.version});
      expect(db.select().from(schema.projectProgressUpdates).all().map(row => row.title).sort())
        .toEqual([progress.title, legacyPayload.title].sort());
      expect(db.select().from(schema.sourceDocuments).where(eq(schema.sourceDocuments.fileSha256, item.fileSha256)).all()).toHaveLength(1);
      expect((await f.api.projectMemory.aiRunStatus({ aiRunId: initial.id })).pendingCount).toBe(0);
    } finally { vi.unstubAllEnvs(); }
  }, 30_000);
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
