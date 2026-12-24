import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { assertTestEnvironment } from "./environment";

// Validate before importing the app, dotenv, or any database module.
const safe=assertTestEnvironment(process.env,process.cwd());
// Local synthetic provider only. New UI tests exercise the real shared-key relay.
const provider=createServer(async(req,res)=>{
  for await (const _chunk of req) { /* drain bounded fixture uploads */ }
  res.setHeader("Content-Type","application/json");
  res.end(JSON.stringify(req.url?.includes("audio")
    ? {text:"浏览器合成转写",duration:1,audio_info:{duration:1,format:"wav"}}
    : {choices:[{message:{content:JSON.stringify({customer_summary:"浏览器合成知识包",pain_points:[],poc_scenarios:[]})},finish_reason:"stop"}]}));
});
await new Promise<void>(resolve=>provider.listen(0,"127.0.0.1",resolve));
const providerAddress=provider.address();
if(!providerAddress || typeof providerAddress==="string")throw Error("Fixture provider address missing");
process.env.LLM_BASE_URL=`http://127.0.0.1:${providerAddress.port}`;
process.env.LLM_API_KEY="test-only-browser-shared-provider";
process.env.AI_CONFIG_ENCRYPTION_KEY=Buffer.alloc(32,11).toString("base64");
const [{createApp},{serve},{serveStaticFiles},{getDb,getSqliteClient},schema,{hashPasswordSync},kit,{ProjectAiCandidateSchema},{candidateDedupeKey}]=await Promise.all([
  import("../../api/app"),import("@hono/node-server"),import("../../api/lib/vite"),
  import("../../api/queries/connection"),import("@db/schema"),import("../../api/services/passwords"),
  import("drizzle-kit/api"),import("@contracts/projectMemoryAi"),import("../../api/services/projectMemoryAi"),
]);
const sqlite=getSqliteClient(),db=getDb();
const riskImageSchema = await import("../../db/project-risk-images-schema");
if(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)throw Error("Browser fixture database must be new");
for(const statement of await kit.generateSQLiteMigration(await kit.generateSQLiteDrizzleJson({}),await kit.generateSQLiteDrizzleJson({...schema,...riskImageSchema})))sqlite.exec(statement);
// Synthetic fixture creation only; requests never create material tables.
for (const file of ["customer-visit-materials.sql", "customer-material-organization.sql", "access-requests.sql"])
  sqlite.exec(fs.readFileSync(path.resolve("db/bootstrap", file), "utf8"));
sqlite.exec(fs.readFileSync(path.resolve("db/bootstrap/library-repositories.sql"), "utf8"));
sqlite.exec(fs.readFileSync(path.resolve("db/bootstrap/knowledge-project-attachments.sql"), "utf8"));
const passwordHash=hashPasswordSync("fixture-browser-password-123");
for(const [id,username,role,status] of [
  [1,"fixture-admin","admin","approved"],[2,"fixture-owner","user","approved"],
  [3,"fixture-member","user","approved"],[4,"fixture-viewer","user","approved"],
  [5,"fixture-disabled","user","disabled"],
] as const)db.insert(schema.users).values({id,username,displayName:username,role,status,passwordHash}).run();
db.insert(schema.users).values({ username: "fixture-first-login", role: "user", status: "approved", passwordHash: hashPasswordSync("1234") }).run();
db.insert(schema.stages).values([
  {name:"虚构商机阶段",stageType:"opportunity",isDefault:1},
  {name:"虚构项目阶段",stageType:"project",isDefault:1},
  ...["产品定位","需求分析","原型设计","程序开发","软件测试","部署上线","持续迭代"]
    .map((name, order) => ({name, order: order + 1, stageType:"project"})),
]).run();
db.insert(schema.customerGroups).values({id:1,name:"远程测试客户",normalizedName:"browser-fixture"}).run();
const quote="会议确认：资料中没有的信息保持为空，不推测、不编造。";
for(const [id,name] of [[1,"远程测试项目"],[2,"AI审核测试项目"]] as const) {
  db.insert(schema.projects).values({id,code:`BROWSER-00${id}`,name,customerGroupId:1,ownerUserId:2,businessType:"project"}).run();
  for(const userId of [2,3])db.insert(schema.projectMembers).values({projectId:id,userId,role:userId===2?"owner":"developer",createdBy:1}).run();
  db.insert(schema.sourceDocuments).values({id,projectId:id,customerGroupId:1,sourceType:"meeting",title:`测试会议资料${id}`,summary:"可以向内部团队展示的摘要",contentText:quote,createdBy:2,occurredAt:new Date("2026-11-01T00:00:00Z")}).run();
  db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:id,status:"ready",parserType:"text",parserVersion:"fixture",contentText:quote}).run();
}
db.insert(schema.sourceDocuments).values({id:3,projectId:1,customerGroupId:1,sourceType:"other",title:"待更换PDF测试资料",summary:"无效文件的历史失败提示测试",mimeType:"application/pdf",fileSha256:"fixture-invalid-pdf",fileSize:55,createdBy:2,occurredAt:new Date("2026-11-01T00:00:00Z")}).run();
db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:3,status:"failed",parserType:"detecting",parserVersion:"workspace-parser-v1",fileSha256:"fixture-invalid-pdf",errorCode:"Invalid PDF structure.",errorMessage:"Invalid PDF structure."}).run();

db.insert(schema.projectPlanItems).values({projectId:1,itemType:"phase",code:"PHASE-001",title:"需求确认阶段",createdBy:2}).run();
db.insert(schema.requirements).values({projectId:1,code:"REQ-001",title:"待分配测试需求",customerStatement:"Synthetic fixture",createdBy:2}).run();
for (const [code, status, title] of [
  ["REQ-002", "confirmed", "已确认派单样例"],
  ["REQ-003", "in_progress", "实现中派单样例"],
  ["REQ-004", "delivered", "已交付派单样例"],
  ["REQ-005", "rejected", "已拒绝派单样例"],
] as const) {
  db.insert(schema.requirements).values({projectId: 1, code, title, status, ownerUserId: 2, createdBy: 2}).run();
}
db.insert(schema.decisions).values({projectId:1,code:"DEC-001",title:"测试决策草稿",problem:"需要人工核对",createdBy:2}).run();
db.insert(schema.deliveryVersions).values({projectId:1,versionNo:"V0.1",name:"浏览器交付草稿",scope:"测试手工维护入口",createdBy:2}).run();
const payload=ProjectAiCandidateSchema.parse({type:"requirement",version:1,sourceDocumentId:2,evidenceQuote:quote,evidenceLocator:{kind:"text",start:0,end:quote.length},title:"AI测试需求建议",customerStatement:quote,businessValue:"减少错误",priority:"high"});
const run=db.insert(schema.projectAiRuns).values({projectId:2,sourceScopeJson:[2],model:"fixture-no-model-call",promptVersion:"fixture",inputHash:"fixture-input",status:"done",baseMemoryRevision:0,createdBy:2}).returning().get();
db.insert(schema.projectAiCandidates).values({projectId:2,aiRunId:run.id,candidateType:payload.type,payloadJson:{...payload},sourceDocumentId:2,evidenceQuote:quote,evidenceLocatorJson:{...payload.evidenceLocator},dedupeKey:candidateDedupeKey(2,payload)}).run();
const skippedPayload = ProjectAiCandidateSchema.parse({...payload, title:"暂不采用的测试需求"});
db.insert(schema.projectAiCandidates).values({projectId:2,aiRunId:run.id,candidateType:skippedPayload.type,payloadJson:{...skippedPayload},sourceDocumentId:2,evidenceQuote:quote,evidenceLocatorJson:{...skippedPayload.evidenceLocator},dedupeKey:candidateDedupeKey(2,skippedPayload)}).run();

db.insert(schema.projects).values({id:3,code:"BROWSER-003",name:"AI故障人工维护项目",customerGroupId:1,ownerUserId:2,businessType:"project",memoryRevision:1,summaryStatus:"stale",summaryGeneratedFromRevision:0}).run();
db.insert(schema.projectMembers).values({projectId:3,userId:2,role:"owner",createdBy:1}).run();
db.insert(schema.projectSummaries).values({projectId:3,memoryRevision:0,status:"done",model:"fixture-no-model-call",promptVersion:"fixture",summaryJson:{objective:"已有人工确认摘要",currentProgress:["历史成果仍可查看"],confirmedRequirements:[],confirmedDecisions:[],currentTasks:[],risksAndBlockers:[],stakeholders:[],nextActions:[]}}).run();

// Isolate this review queue from the edit-and-confirm and handoff fixtures.
db.insert(schema.projects).values({id:4,code:"BROWSER-004",name:"虚构进展项目",customerGroupId:1,ownerUserId:2}).run();
db.insert(schema.projectMembers).values({projectId:4,userId:2,role:"owner",createdBy:2}).run();
const reviewSource = db.insert(schema.sourceDocuments).values({projectId:4,customerGroupId:1,sourceType:"file",title:"虚构进展.xlsx",occurredAt:new Date(),createdBy:2}).returning().get();
db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:reviewSource.id,status:"ready",parserType:"spreadsheet",parserVersion:"fixture",contentText:quote}).run();
const progressRun = db.insert(schema.projectAiRuns).values({projectId:4,sourceScopeJson:[reviewSource.id],model:"fixture",promptVersion:"fixture",inputHash:"fixture-progress",status:"done",createdBy:2}).returning().get();
for (const [title,evidenceQuote] of [["旧日期的进展",quote],["缺少来源的进展","原文没有这一句"]]) {
  const row = {type:"progress_update" as const,version:1 as const,title,completedItems:"已核对",inProgressItems:null,blockers:null,nextSteps:null,
    occurredAt:"2020-01-01T00:00:00Z",sourceDocumentId:reviewSource.id,evidenceQuote,evidenceLocator:{kind:"spreadsheet" as const,sheet:"进展",range:"A1:A1",start:0,end:quote.length}};
  db.insert(schema.projectAiCandidates).values({projectId:4,aiRunId:progressRun.id,candidateType:row.type,payloadJson:row,sourceDocumentId:reviewSource.id,
    evidenceQuote,evidenceLocatorJson:row.evidenceLocator,dedupeKey:candidateDedupeKey(4,row)}).run();
}
for (let i=1;i<=4;i++) db.insert(schema.projectProgressUpdates).values({projectId:4,title:`最近进展${i}`,occurredAt:new Date(),createdBy:2}).run();

const {seedBrowserExportHistory}=await import("./exportHistoryBatches");
seedBrowserExportHistory(db);
const publicRoot=path.resolve("/scratch/browser-active");
if(!fs.existsSync(path.join(publicRoot,"index.html")) || fs.existsSync(path.join(publicRoot,"prototype.html")))throw Error("Browser tests require a real frontend build without the prototype entry");
const app=createApp();
serveStaticFiles(app, publicRoot);
const server=serve({fetch:app.fetch,hostname:"127.0.0.1",port:4197});
console.log(`Browser fixture ready; run=${path.basename(safe.root)}; no external services`);
process.once("SIGTERM",()=>{provider.closeAllConnections();provider.close();server.close(()=>{sqlite.close();process.exit(0);});});
