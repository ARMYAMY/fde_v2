import { knowledgePackRouter } from "./interfaces/knowledge-pack/router";
import { accessRequestRouter } from "./interfaces/access/search";
import { createRouter, publicQuery } from "./middleware";
import { authRouter } from "./routers/auth";
import { aiSettingsRouter } from "./routers/aiSettings";
import { userAdminRouter } from "./routers/userAdmin";
import { customerRouter } from "./routers/customer";
import {
  pocScenarioRouter,
  painPointRouter,
  aiOpportunityRouter,
  talkTrackRouter,
  faqItemRouter,
  riskItemRouter,
  stakeholderRouter,
  openQuestionRouter,
} from "./routers/modules";
import { stageRouter } from "./routers/stage";
import { weeklyProgressRouter } from "./routers/weeklyProgress";
import { milestoneRouter } from "./routers/milestone";
import { staffRouter, staffProjectRouter } from "./routers/staff";
import { aggregateRouter } from "./routers/aggregate";
import { weeklyReportRouter } from "./routers/weeklyReport";
import { visitAnalysisRouter } from "./routers/visitAnalysis";
import { visitAnalysisHistoryRouter } from "./routers/visitAnalysisHistory";
import { actionItemRouter } from "./routers/actionItems";
import { visitBriefRouter } from "./routers/visitBrief";
import { customerGroupRouter } from "./routers/customerGroup";
import { knowledgeBaseRouter } from "./routers/knowledgeBase";
import { candidateRouter } from "./routers/candidate";
import { projectRouter } from "./routers/project";
import { legacyRecordsRouter } from "./routers/legacyRecords";
import { workspaceOpsRouter } from "./routers/workspaceOps";
import { projectMemoryRouter } from "./routers/projectMemory";
import { requirementRouter } from "./routers/requirement";
import { decisionRouter } from "./routers/decision";
import { projectPlanRouter } from "./routers/projectPlan";
import { projectStakeholderRouter } from "./routers/projectStakeholder";
import { projectRiskRouter } from "./routers/projectRisk";
import { deliveryRouter } from "./routers/delivery";
import { libraryRecycleRouter } from "./routers/projectLibraryRecycle";
import { projectExportRouter } from "./routers/projectExport";
import { libraryRepositoriesRouter } from "./routers/projectLibraryRepositories";
import { githubIntegrationRouter } from "./routers/githubIntegration";
import { quoteRouter } from "./routers/quote";
import { quoteMemoryRouter } from "./routers/quoteMemory";
import { quoteConfirmationRouter } from "./routers/quoteConfirmation";
import { quoteContractRouter } from "./routers/quoteContract";
import { openjiuwenRouter } from "./routers/openjiuwen";
import { openjiuwenKbRouter } from "./routers/openjiuwenKb";
import { openjiuwenDataRouter } from "./routers/openjiuwenData";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  accessRequest: accessRequestRouter,
  aiSettings: aiSettingsRouter,
  userAdmin: userAdminRouter,
  customer: customerRouter,
  pocScenario: pocScenarioRouter,
  painPoint: painPointRouter,
  aiOpportunity: aiOpportunityRouter,
  talkTrack: talkTrackRouter,
  faqItem: faqItemRouter,
  riskItem: riskItemRouter,
  stakeholder: stakeholderRouter,
  openQuestion: openQuestionRouter,
  stage: stageRouter,
  weeklyProgress: weeklyProgressRouter,
  milestone: milestoneRouter,
  staff: staffRouter,
  staffProject: staffProjectRouter,
  aggregate: aggregateRouter,
  weeklyReport: weeklyReportRouter,
  visitAnalysis: visitAnalysisRouter,
  visitAnalysisHistory: visitAnalysisHistoryRouter,
  actionItem: actionItemRouter,
  visitBrief: visitBriefRouter,
  customerGroup: customerGroupRouter,
  knowledgeBase: knowledgeBaseRouter,
  knowledgePack: knowledgePackRouter(Object.prototype.hasOwnProperty.call(customerGroupRouter, "knowledgeSnapshot")),
  candidate: candidateRouter,
  project: projectRouter,
  legacyRecords: legacyRecordsRouter,
  workspaceOps: workspaceOpsRouter,
  projectMemory: projectMemoryRouter,
  requirement: requirementRouter,
  decision: decisionRouter,
  projectPlan: projectPlanRouter,
  projectStakeholder: projectStakeholderRouter,
  projectRisk: projectRiskRouter,
  delivery: deliveryRouter,
  libraryRecycle: libraryRecycleRouter,
  projectExport: projectExportRouter,
  libraryRepositories: libraryRepositoriesRouter,
  githubIntegration: githubIntegrationRouter,
  quote: quoteRouter,
  quoteMemory: quoteMemoryRouter,
  quoteConfirmation: quoteConfirmationRouter,
  quoteContract: quoteContractRouter,
  openjiuwen: openjiuwenRouter,
  openjiuwenKb: openjiuwenKbRouter,
  openjiuwenData: openjiuwenDataRouter,
});

export type AppRouter = typeof appRouter;
