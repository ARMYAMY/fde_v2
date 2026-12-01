import { ProjectAiOutputSchema, type ProjectAiCandidate } from "@contracts/projectMemoryAi";
import {
  findCandidateRun, markCandidateRunRunning, listCandidateSourceExtractions,
  loadCandidateProjectContext, listPendingRequirementCandidates, saveCandidateBatch,
  markCandidateRunFailed, type CandidateSourceExtraction, type CandidateKey,
} from "@db/repositories/project-ai/candidateRepository";
import { env } from "../../lib/env";
import { chatJson } from "../../lib/llm";
import {
  PROJECT_REQUIREMENT_ORGANIZATION_RULES, PROJECT_PLAN_ORGANIZATION_RULES,
  pendingRequirementContext,
} from "../../services/projectAiPrompt";

/** Existing policies are supplied by the worker adapter, not by HTTP input.
 * This keeps one implementation without importing the legacy service back here.
 */
type CandidatePolicies = {
  resolveEvidenceLocator: (extraction: CandidateSourceExtraction, quote: string) => Record<string, unknown> | null;
  candidateDedupeKey: CandidateKey;
};

export async function extractProjectCandidates(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>,
  policies: CandidatePolicies
) {
  const aiRunId = Number(payload.aiRunId);
  const run = await findCandidateRun(aiRunId);
  if (!run) throw new Error("AI分析批次不存在");
  await markCandidateRunRunning(aiRunId);
  try {
    const sourceIds = run.sourceScopeJson;
    const rows = await listCandidateSourceExtractions(run.projectId, sourceIds);
    const latest = new Map<number, (typeof rows)[number]>();
    for (const row of rows)
      if (!latest.has(row.source.id)) latest.set(row.source.id, row);
    if (latest.size !== sourceIds.length)
      throw new Error("部分资料尚未完成解析或低置信度结果尚未确认");
    await progress(20, "整理证据文本");
    const evidencePack = [...latest.values()]
      .map(
        ({ source, extraction }) =>
          `\n=== SOURCE ${source.id}: ${source.title} ===\n${(extraction.contentText ?? "").slice(0, 100_000)}`
      )
      .join("\n")
      .slice(0, 240_000);
    const [
      projectRow,
      requirementRows,
      decisionRows,
      planRows,
      riskRows,
      stakeholderRows,
      progressRows,
    ] = await loadCandidateProjectContext(run.projectId);
    const projectSnapshot = JSON.stringify({
      memoryRevision: run.baseMemoryRevision,
      project: projectRow[0]
        ? {
            id: projectRow[0].id,
            background: projectRow[0].background,
            objective: projectRow[0].objective,
            scope: projectRow[0].scope,
            currentSituation: projectRow[0].currentSituation,
          }
        : null,
      requirements: requirementRows.map(row => ({
        id: row.id,
        code: row.code,
        title: row.title,
        customerStatement: row.customerStatement,
        businessValue: row.businessValue,
        priority: row.priority,
        status: row.status,
      })),
      decisions: decisionRows.map(row => ({
        id: row.id,
        code: row.code,
        title: row.title,
        problem: row.problem,
        finalChoice: row.finalChoice,
        rationale: row.rationale,
        status: row.status,
      })),
      plan: planRows.map(row => ({
        id: row.id,
        code: row.code,
        type: row.itemType,
        parentId: row.parentId,
        title: row.title,
        description: row.description,
        priority: row.priority,
        status: row.status,
        plannedStartDate: row.plannedStartDate,
        plannedEndDate: row.plannedEndDate,
        expectedOutcome: row.expectedOutcome,
      })),
      risks: riskRows.map(row => ({
        id: row.id,
        code: row.code,
        description: row.description,
        impact: row.impact,
        likelihood: row.likelihood,
        mitigation: row.mitigation,
        status: row.status,
      })),
      stakeholders: stakeholderRows
        .filter(row => !row.archivedAt)
        .map(row => ({
          id: row.id,
          name: row.name,
          title: row.title,
          projectRole: row.projectRole,
          concerns: row.concerns,
          influence: row.influence,
          attitude: row.attitude,
        })),
      recentProgress: progressRows.map(row => ({
        id: row.id,
        title: row.title,
        completedItems: row.completedItems,
        inProgressItems: row.inProgressItems,
        blockers: row.blockers,
        nextSteps: row.nextSteps,
        occurredAt: row.occurredAt,
      })),
    });
    const pendingRequirements = await listPendingRequirementCandidates(run.projectId);
    const output = await chatJson(
      [
        {
          role: "system",
          content: `你是项目资料增量整理助手。只依据给定资料提取候选，并对照当前正式项目快照判断是新增、更新、完成、冲突或可能重复。每条必须逐字引用资料中真实存在的 evidenceQuote，并使用标题中 SOURCE 后的数字作为 sourceDocumentId。所有update、complete、conflict和possible_duplicate建议必须填写快照中真实存在且类型匹配的targetEntityId与targetEntityType；无法确定目标时只能输出create或不输出。讨论中的设想不能当作已确认决策；没有证据就不要输出。不得建议修改项目名称、客户、编号、负责人、权限、项目状态或项目的业务阶段（projects.stageId）；但项目计划中的 plan_phase 与 action_item 必须按项目计划整理规则完整输出。资料没有明确人员和日期时必须返回null。

${PROJECT_REQUIREMENT_ORGANIZATION_RULES}

${PROJECT_PLAN_ORGANIZATION_RULES}

只输出以下严格JSON结构：
{"candidates":[
  {"type":"project_profile","version":1,"operation":"update","targetEntityType":"project","targetEntityId":1,"candidateKey":"profile-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"background":null,"objective":null,"scope":null,"currentSituation":null},
  {"type":"requirement","version":1,"operation":"create|update|complete|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"req-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","customerStatement":null,"businessValue":null,"priority":"high|medium|low"},
  {"type":"decision","version":1,"operation":"create|update|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"decision-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","problem":null,"finalChoice":null,"rationale":null,"options":[{"title":"...","pros":null,"cons":null,"rejectionReason":null}]},
  {"type":"plan_phase","version":1,"operation":"create|update|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"phase-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","description":null,"plannedStartDate":null,"plannedEndDate":null,"expectedOutcome":null},
  {"type":"plan_phase","version":1,"operation":"create|update|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"phase-2","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","description":null,"plannedStartDate":null,"plannedEndDate":null,"expectedOutcome":null},
  {"type":"action_item","version":1,"operation":"create|update|complete|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"task-1","dependsOnKeys":["phase-1"],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","description":null,"suggestedOwnerName":null,"phaseCandidateKey":"phase-1","phaseId":null,"requirementCandidateKeys":["req-1"],"requirementIds":[],"plannedStartDate":null,"dueDate":null,"priority":"high|medium|low","expectedOutcome":null,"dependencyNote":null},
  {"type":"action_item","version":1,"operation":"create|update|complete|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"task-2","dependsOnKeys":["phase-2"],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","description":null,"suggestedOwnerName":null,"phaseCandidateKey":"phase-2","phaseId":null,"requirementCandidateKeys":[],"requirementIds":[],"plannedStartDate":null,"dueDate":null,"priority":"high|medium|low","expectedOutcome":null,"dependencyNote":null},
  {"type":"progress_update","version":1,"operation":"create","targetEntityType":null,"targetEntityId":null,"candidateKey":"progress-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","completedItems":null,"inProgressItems":null,"blockers":null,"nextSteps":null,"occurredAt":null},
  {"type":"risk","version":1,"operation":"create|update|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"risk-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"description":"...","impact":null,"likelihood":"high|medium|low","mitigation":null},
  {"type":"stakeholder","version":1,"operation":"create|update|conflict|possible_duplicate","targetEntityType":null,"targetEntityId":null,"candidateKey":"person-1","dependsOnKeys":[],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"name":"...","title":null,"projectRole":null,"concerns":null,"influence":"high|medium|low","attitude":"supportive|neutral|opposed|unknown"},
  {"type":"delivery_draft","version":1,"operation":"create","targetEntityType":null,"targetEntityId":null,"candidateKey":"delivery-1","dependsOnKeys":["req-1"],"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"versionNo":"V0.1","name":"...","scope":"...","plannedReleaseDate":null,"knownIssues":null,"requirementCandidateKeys":["req-1"],"requirementIds":[],"artifacts":[{"artifactType":"demo|document|prompt|repository|deployment|script|other","name":"...","externalUrl":null,"description":null}]}
]}
evidenceLocator会由系统依据原文重新计算，你仍需输出合法结构。日期必须是YYYY-MM-DD或null，occurredAt必须是ISO时间或null。交付草稿只能根据原文填写版本、范围、交付物和已知问题；不得生成测试结果、部署地址、客户反馈或验收结论。下面会先给出当前正式项目快照，再给出本次资料。`,
        },
        {
          role: "user",
          content: `CURRENT PROJECT SNAPSHOT\n${projectSnapshot}\n\nPENDING REQUIREMENT SUGGESTIONS（非正式事实，仅供去重参考；有上下文长度限制，可能未包含全部历史细节，不得据此省略本次未覆盖的新信息）\n${JSON.stringify(pendingRequirementContext(pendingRequirements))}\n\nNEW EVIDENCE\n${evidencePack}`,
        },
      ],
      ProjectAiOutputSchema,
      { temperature: 0.1, maxTokens: 12000, maxAttempts: 2 }
    );
    await progress(75, "校验证据位置");
    const accepted = output.candidates.flatMap(candidate => {
      if (candidate.type === "delivery_draft" && !env.featureProjectDelivery)
        return [];
      const source = latest.get(candidate.sourceDocumentId);
      const locator = source
        ? policies.resolveEvidenceLocator(source.extraction, candidate.evidenceQuote)
        : null;
      return locator
        ? [{ ...candidate, evidenceLocator: locator } as ProjectAiCandidate]
        : [];
    });
    saveCandidateBatch(run, accepted, policies.candidateDedupeKey);
    return {
      aiRunId,
      received: output.candidates.length,
      accepted: accepted.length,
      discardedWithoutEvidence: output.candidates.length - accepted.length,
    };
  } catch (error) {
    await markCandidateRunFailed(run.id, error);
    throw error;
  }
}
