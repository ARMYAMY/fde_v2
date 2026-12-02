import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";

const base = {
  version: 1 as const,
  sourceDocumentId: 5,
  evidenceQuote: "\u3000证据Ａ\t\nＢ\u3000",
  evidenceLocator: { kind: "text" as const, start: 2, end: 9 },
  candidateKey: "model-local-key",
  dependsOnKeys: ["model-local-dependency"],
};

const requirement = {
  ...base,
  type: "requirement",
  title: "需求",
  customerStatement: "原样Ａ",
  businessValue: null,
  priority: "high",
} satisfies ProjectAiCandidate;

// Hand-written full UTF-8 preimages and their literal SHA-256 digests.
// An explicitly undefined object field contributes the bare token undefined.
export const candidateGoldens: ReadonlyArray<{
  name: string;
  projectId: number;
  candidate: ProjectAiCandidate;
  material: string;
  hash: string;
}> = [
  {
    name: "project_profile",
    projectId: 17,
    candidate: { ...base, type: "project_profile", objective: "目标", background: null, scope: "范围", currentSituation: null },
    material: '17|project_profile|{"background":null,"currentSituation":null,"evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","objective":"目标","scope":"范围","sourceDocumentId":5,"type":"project_profile","version":1}',
    hash: "b6036a5a34f930bd57ca441e95c55a91d70b8fd259774d6ed018b31e2a178157",
  },
  {
    name: "requirement (target omitted)",
    projectId: 17,
    candidate: requirement,
    material: '17|requirement|{"businessValue":null,"customerStatement":"原样Ａ","evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","priority":"high","sourceDocumentId":5,"title":"需求","type":"requirement","version":1}',
    hash: "f605fc4c8b59256e41c1636c9c2fb806955945721fd88435ac26cc16f3a608e2",
  },
  {
    name: "decision",
    projectId: 17,
    candidate: {
      ...base, type: "decision", title: "路径", problem: null, rationale: null,
      finalChoice: "乙",
      options: [
        { title: "乙", pros: "可复用", cons: null, rejectionReason: null },
        { title: "甲", pros: null, cons: "偏慢", rejectionReason: "等待" },
      ],
    },
    material: '17|decision|{"evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","finalChoice":"乙","options":[{"cons":null,"pros":"可复用","rejectionReason":null,"title":"乙"},{"cons":"偏慢","pros":null,"rejectionReason":"等待","title":"甲"}],"problem":null,"rationale":null,"sourceDocumentId":5,"title":"路径","type":"decision","version":1}',
    hash: "55f3456d3641b42bb614873bab7c1dba3196cac2a00128448c8688c5ff654148",
  },
  {
    name: "plan_phase",
    projectId: 17,
    candidate: {
      ...base, type: "plan_phase", title: "阶段", plannedStartDate: "2026-01-03",
      plannedEndDate: null, expectedOutcome: "核验", description: null,
    },
    material: '17|plan_phase|{"description":null,"evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","expectedOutcome":"核验","plannedEndDate":null,"plannedStartDate":"2026-01-03","sourceDocumentId":5,"title":"阶段","type":"plan_phase","version":1}',
    hash: "92488d4090ae8ada90b8eece22fda8ca08ebe24a74f50440d5acd89817295448",
  },
  {
    name: "action_item",
    projectId: 17,
    candidate: {
      ...base, type: "action_item", title: "行动", dueDate: null, description: null,
      suggestedOwnerName: null, priority: "low", phaseCandidateKey: "phase-model-1",
      requirementCandidateKeys: ["req-b", "req-a"], requirementIds: [9, 3],
    },
    material: '17|action_item|{"description":null,"dueDate":null,"evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","phaseCandidateKey":null,"priority":"low","requirementCandidateKeys":["req-b","req-a"],"requirementIds":[9,3],"sourceDocumentId":5,"suggestedOwnerName":null,"title":"行动","type":"action_item","version":1}',
    hash: "fbdac7d8b41190eee4f3a784bc03da67ec029deed7d241ea8187a939aaf0b02d",
  },
  {
    name: "progress_update",
    projectId: 17,
    candidate: {
      ...base, type: "progress_update", title: "进展", nextSteps: null,
      inProgressItems: "核验", occurredAt: null, blockers: null, completedItems: "准备",
    },
    material: '17|progress_update|{"blockers":null,"completedItems":"准备","evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","inProgressItems":"核验","nextSteps":null,"occurredAt":null,"sourceDocumentId":5,"title":"进展","type":"progress_update","version":1}',
    hash: "fd907231ce4329a21c53d57247d068853cfede0fea547bf0c8cfba60d89a868e",
  },
  {
    name: "risk",
    projectId: 17,
    candidate: { ...base, type: "risk", description: "延期", mitigation: null, impact: "进度", likelihood: "medium" },
    material: '17|risk|{"description":"延期","evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","impact":"进度","likelihood":"medium","mitigation":null,"sourceDocumentId":5,"type":"risk","version":1}',
    hash: "df4639325bb0f6d0d098a1af396d0583eb24f4bf180410a0f6c1430afd5a57ca",
  },
  {
    name: "stakeholder",
    projectId: 17,
    candidate: {
      ...base, type: "stakeholder", name: "测试角色", title: null, projectRole: "核验",
      concerns: null, influence: "low", attitude: "neutral",
    },
    material: '17|stakeholder|{"attitude":"neutral","concerns":null,"evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","influence":"low","name":"测试角色","projectRole":"核验","sourceDocumentId":5,"title":null,"type":"stakeholder","version":1}',
    hash: "51f51fa63f2b6c1c8f7ee578276fbbff135a867d81724eb7f3c86489ba9dfc9c",
  },
  {
    name: "delivery_draft",
    projectId: 17,
    candidate: {
      ...base, type: "delivery_draft", versionNo: "V1", name: "交付",
      scope: "说明", plannedReleaseDate: null, knownIssues: null,
      artifacts: [{ name: "说明书", artifactType: "document", description: null, externalUrl: null }],
    },
    material: '17|delivery_draft|{"artifacts":[{"artifactType":"document","description":null,"externalUrl":null,"name":"说明书"}],"evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","knownIssues":null,"name":"交付","plannedReleaseDate":null,"scope":"说明","sourceDocumentId":5,"type":"delivery_draft","version":1,"versionNo":"V1"}',
    hash: "1b0117e76c1bc35817066cf9906bb53396815e7b2b0805fbc04f4a23d9b0c06b",
  },
  {
    name: "requirement (undefined target)",
    projectId: 17,
    candidate: { ...requirement, targetEntityId: undefined },
    material: '17|requirement|{"businessValue":null,"customerStatement":"原样Ａ","evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","priority":"high","sourceDocumentId":5,"targetEntityId":undefined,"title":"需求","type":"requirement","version":1}',
    hash: "79cfa1b0faa5839555acbd9c316046efb06f4c0d5c102d688c6b63f642056eac",
  },
  {
    name: "requirement (null target)",
    projectId: 17,
    candidate: { ...requirement, targetEntityId: null },
    material: '17|requirement|{"businessValue":null,"customerStatement":"原样Ａ","evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","priority":"high","sourceDocumentId":5,"targetEntityId":null,"title":"需求","type":"requirement","version":1}',
    hash: "ee822879d428e70f3bf2f1b926cee7b609dab0bad1e4fbc5840f0070cf34d9e7",
  },
  {
    name: "same requirement in a different project",
    projectId: 18,
    candidate: requirement,
    material: '18|requirement|{"businessValue":null,"customerStatement":"原样Ａ","evidenceLocator":{"end":9,"kind":"text","start":2},"evidenceQuote":"证据A B","priority":"high","sourceDocumentId":5,"title":"需求","type":"requirement","version":1}',
    hash: "43928f9d16731ba065dac2d18854c5fd078a4be32bb2cda85e331e81a5cfc7db",
  },
];
