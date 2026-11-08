import fs from "node:fs";
import path from "node:path";
import { assertTestEnvironment } from "./environment";

// Validate before importing the app, dotenv, or any database module.
const safe=assertTestEnvironment(process.env,process.cwd());
const [{createApp},{serve},{serveStatic},{getDb,getSqliteClient},schema,{hashPassword},kit,{ProjectAiCandidateSchema},{candidateDedupeKey}]=await Promise.all([
  import("../../api/app"),import("@hono/node-server"),import("@hono/node-server/serve-static"),
  import("../../api/queries/connection"),import("@db/schema"),import("../../api/services/passwords"),
  import("drizzle-kit/api"),import("@contracts/projectMemoryAi"),import("../../api/services/projectMemoryAi"),
]);
const sqlite=getSqliteClient(),db=getDb();
if(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)throw Error("Browser fixture database must be new");
for(const statement of await kit.generateSQLiteMigration(await kit.generateSQLiteDrizzleJson({}),await kit.generateSQLiteDrizzleJson(schema)))sqlite.exec(statement);
const passwordHash=hashPassword("fixture-browser-password-123");
for(const [id,username,role,status] of [
  [1,"fixture-admin","admin","approved"],[2,"fixture-owner","user","approved"],
  [3,"fixture-member","user","approved"],[4,"fixture-viewer","user","approved"],
  [5,"fixture-disabled","user","disabled"],
] as const)db.insert(schema.users).values({id,username,displayName:username,role,status,passwordHash}).run();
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
db.insert(schema.decisions).values({projectId:1,code:"DEC-001",title:"测试决策草稿",problem:"需要人工核对",createdBy:2}).run();
db.insert(schema.deliveryVersions).values({projectId:1,versionNo:"V0.1",name:"浏览器交付草稿",scope:"测试手工维护入口",createdBy:2}).run();
const payload=ProjectAiCandidateSchema.parse({type:"requirement",version:1,sourceDocumentId:2,evidenceQuote:quote,evidenceLocator:{kind:"text",start:0,end:quote.length},title:"AI测试需求建议",customerStatement:quote,businessValue:"减少错误",priority:"high"});
const run=db.insert(schema.projectAiRuns).values({projectId:2,sourceScopeJson:[2],model:"fixture-no-model-call",promptVersion:"fixture",inputHash:"fixture-input",status:"done",baseMemoryRevision:0,createdBy:2}).returning().get();
db.insert(schema.projectAiCandidates).values({projectId:2,aiRunId:run.id,candidateType:payload.type,payloadJson:{...payload},sourceDocumentId:2,evidenceQuote:quote,evidenceLocatorJson:{...payload.evidenceLocator},dedupeKey:candidateDedupeKey(2,payload)}).run();

db.insert(schema.projects).values({id:3,code:"BROWSER-003",name:"AI故障人工维护项目",customerGroupId:1,ownerUserId:2,businessType:"project",memoryRevision:1,summaryStatus:"stale",summaryGeneratedFromRevision:0}).run();
db.insert(schema.projectMembers).values({projectId:3,userId:2,role:"owner",createdBy:1}).run();
db.insert(schema.projectSummaries).values({projectId:3,memoryRevision:0,status:"done",model:"fixture-no-model-call",promptVersion:"fixture",summaryJson:{objective:"已有人工确认摘要",currentProgress:["历史成果仍可查看"],confirmedRequirements:[],confirmedDecisions:[],currentTasks:[],risksAndBlockers:[],stakeholders:[],nextActions:[]}}).run();

// Synthetic analogue of the real acceptance: no customer files or production rows.
db.insert(schema.projects).values({id:4,code:"BROWSER-004",name:"综合验收项目",customerGroupId:1,ownerUserId:2,businessType:"project",background:"可人工维护的项目背景"}).run();
for(const userId of [2,3])db.insert(schema.projectMembers).values({projectId:4,userId,role:userId===2?"owner":"developer",createdBy:1}).run();
db.insert(schema.sourceDocuments).values({id:4,projectId:4,customerGroupId:1,sourceType:"meeting",title:"综合验收会议",summary:"合成业务闭环资料摘要",contentText:quote,createdBy:2,occurredAt:new Date("2026-11-01T00:00:00Z")}).run();
db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:4,status:"ready",parserType:"text",parserVersion:"fixture",contentText:quote}).run();
db.insert(schema.projectPlanItems).values({projectId:4,itemType:"phase",code:"PHASE-001",title:"既有实施阶段",createdBy:2}).run();
db.insert(schema.requirements).values({projectId:4,code:"REQ-001",title:"既有业务需求",customerStatement:quote,createdBy:2}).run();
db.insert(schema.projectRisks).values({projectId:4,code:"RISK-001",description:"已分配的风险",impact:"等待资料",ownerUserId:3,createdBy:2}).run();
db.insert(schema.deliveryVersions).values({projectId:4,versionNo:"V0.1",name:"综合验收草稿",scope:"合成版本范围",createdBy:2}).run();
const acceptanceRun=db.insert(schema.projectAiRuns).values({projectId:4,sourceScopeJson:[4],model:"fixture-no-model-call",promptVersion:"fixture",inputHash:"acceptance-current",status:"done",baseMemoryRevision:0,createdBy:2}).returning().get();
const evidence={version:1,sourceDocumentId:4,evidenceQuote:quote,evidenceLocator:{kind:"text",start:0,end:quote.length},operation:"create"};
const acceptancePayloads=[
  {type:"project_profile",candidateKey:"profile",background:"AI整理后的背景",objective:"合成业务目标",scope:"合成范围",currentSituation:"等待人工验收"},
  {type:"requirement",candidateKey:"req",title:"完整业务能力需求",customerStatement:quote,businessValue:"降低错误",priority:"high"},
  {type:"decision",candidateKey:"decision",title:"有证据的业务决策",problem:"避免猜测",finalChoice:"缺失信息留空",rationale:quote,options:[]},
  {type:"plan_phase",candidateKey:"phase",title:"AI建议实施阶段",description:"合成计划",plannedStartDate:null,plannedEndDate:null,expectedOutcome:"完成验证"},
  {type:"action_item",candidateKey:"task",title:"AI确认后可编辑的任务",description:"合成实施任务",suggestedOwnerName:null,phaseCandidateKey:"phase",requirementCandidateKeys:["req"],dependsOnKeys:["phase"],dueDate:null,priority:"high"},
  {type:"progress_update",candidateKey:"progress",title:"AI确认后的阶段简报",completedItems:"已核对合成资料",inProgressItems:null,blockers:null,nextSteps:"人工继续维护",occurredAt:null},
  {type:"risk",candidateKey:"risk",description:"AI识别的合成风险",impact:"影响实施",likelihood:"low",mitigation:"先核对资料"},
  {type:"stakeholder",candidateKey:"person",name:"合成客户联系人",title:"业务代表",projectRole:"客户",concerns:"准确性",influence:"medium",attitude:"neutral"},
  {type:"action_item",candidateKey:"broken-task",title:"关联缺失的任务建议",description:"应在确认前提示关联缺失",suggestedOwnerName:null,phaseCandidateKey:"phase",requirementCandidateKeys:["discarded-req"],dueDate:null,priority:"medium"},
];
for(const raw of acceptancePayloads){const candidate=ProjectAiCandidateSchema.parse({...evidence,...raw});db.insert(schema.projectAiCandidates).values({projectId:4,aiRunId:acceptanceRun.id,candidateType:candidate.type,operationType:candidate.operation,candidateKey:candidate.candidateKey,payloadJson:{...candidate},sourceDocumentId:4,evidenceQuote:quote,evidenceLocatorJson:{...candidate.evidenceLocator},dedupeKey:candidateDedupeKey(4,candidate)}).run();}
const olderRun=db.insert(schema.projectAiRuns).values({projectId:4,sourceScopeJson:[4],model:"fixture-no-model-call",promptVersion:"fixture",inputHash:"acceptance-older",status:"done",baseMemoryRevision:0,createdBy:2,createdAt:new Date("2026-10-01")}).returning().get();
const historical=ProjectAiCandidateSchema.parse({...evidence,type:"requirement",title:"历史待审不能混入当前概览",customerStatement:quote,businessValue:null,priority:"low"});
db.insert(schema.projectAiCandidates).values({projectId:4,aiRunId:olderRun.id,candidateType:"requirement",payloadJson:{...historical},sourceDocumentId:4,evidenceQuote:quote,evidenceLocatorJson:{...historical.evidenceLocator},dedupeKey:candidateDedupeKey(4,historical)}).run();

// Navigation tests have their own formal objects; an unrelated AI test may fail.
db.insert(schema.projects).values({id:5,code:"BROWSER-005",name:"独立导航验收项目",customerGroupId:1,ownerUserId:2,businessType:"project"}).run();
db.insert(schema.projectMembers).values({projectId:5,userId:2,role:"owner",createdBy:1}).run();
const navPhase=db.insert(schema.projectPlanItems).values({projectId:5,itemType:"phase",code:"PHASE-001",title:"导航验收阶段",createdBy:2}).returning().get();
const navTask=db.insert(schema.projectPlanItems).values({projectId:5,parentId:navPhase.id,itemType:"task",code:"TASK-001",title:"独立导航任务",createdBy:2}).returning().get();
db.insert(schema.projectEvents).values({projectId:5,eventType:"project_state",title:"创建独立导航任务",occurredAt:new Date(),targetType:"project_plan_item",targetId:navTask.id,actionType:"project_plan.task_created",importance:"normal",uniqueKey:"fixture:navigation:task",createdBy:2}).run();
db.insert(schema.deliveryVersions).values({projectId:5,versionNo:"V0.1",name:"综合验收草稿",scope:"独立导航验证",createdBy:2}).run();

const publicRoot=path.resolve("/scratch/browser-public");
if(!fs.existsSync(path.join(publicRoot,"index.html")) || fs.existsSync(path.join(publicRoot,"prototype.html")))throw Error("Browser tests require a real frontend build without the prototype entry");
const app=createApp();
app.use("/prototype-preview/*",serveStatic({root:"/scratch/prototype-public",rewriteRequestPath:request=>request.replace(/^\/prototype-preview/,"")}));
app.use("*",serveStatic({root:publicRoot}));
app.notFound(c=>c.req.header("accept")?.includes("text/html")?c.html(fs.readFileSync(path.join(publicRoot,"index.html"),"utf8")):c.json({error:"Not Found"},404));
const server=serve({fetch:app.fetch,hostname:"127.0.0.1",port:4197});
console.log(`Browser fixture ready; run=${path.basename(safe.root)}; no external services`);
process.once("SIGTERM",()=>{
  // This disposable fixture has no requests to preserve at test shutdown.
  const deadline=setTimeout(()=>process.exit(1),3000);
  server.close(()=>{clearTimeout(deadline);sqlite.close();process.exit(0);});
  if ("closeAllConnections" in server && typeof server.closeAllConnections === "function") server.closeAllConnections();
});
