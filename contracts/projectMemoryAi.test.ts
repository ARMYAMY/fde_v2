import { describe, expect, it } from "vitest";
import { ProjectAiOutputSchema } from "./projectMemoryAi";

describe("nine project assistant candidate types", () => {
  it("keeps each payload type strictly validated", () => {
    const base = {
      version: 1,
      sourceDocumentId: 1,
      evidenceQuote: "原文证据",
      evidenceLocator: { kind: "text", start: 0, end: 4 },
    };
    const candidates = [
      {
        ...base,
        type: "project_profile",
        operation: "update",
        targetEntityType: "project",
        targetEntityId: 1,
        background: "项目背景",
        objective: "项目目标",
        scope: null,
        currentSituation: null,
      },
      {
        ...base,
        type: "requirement",
        title: "需求",
        customerStatement: null,
        businessValue: null,
        priority: "medium",
      },
      {
        ...base,
        type: "decision",
        title: "决策",
        problem: null,
        finalChoice: "采用方案A",
        rationale: null,
        options: [],
      },
      {
        ...base,
        type: "action_item",
        title: "任务",
        description: null,
        suggestedOwnerName: null,
        dueDate: null,
        priority: "low",
      },
      {
        ...base,
        type: "plan_phase",
        title: "需求确认",
        description: null,
        plannedStartDate: null,
        plannedEndDate: null,
        expectedOutcome: "完成需求基线",
      },
      {
        ...base,
        type: "progress_update",
        title: "完成第一轮梳理",
        completedItems: "已整理需求",
        inProgressItems: null,
        blockers: null,
        nextSteps: "负责人确认",
        occurredAt: null,
      },
      {
        ...base,
        type: "risk",
        description: "风险",
        impact: null,
        likelihood: "high",
        mitigation: null,
      },
      {
        ...base,
        type: "stakeholder",
        name: "客户甲",
        title: null,
        projectRole: null,
        concerns: null,
        influence: "medium",
        attitude: "unknown",
      },
      {
        ...base,
        type: "delivery_draft",
        versionNo: "V0.2",
        name: "字段提取优化版",
        scope: "补充主单字段与箱明细提取",
        plannedReleaseDate: null,
        knownIssues: "扫描件需要人工复核",
        requirementCandidateKeys: ["req-1"],
        requirementIds: [],
        artifacts: [
          {
            artifactType: "document",
            name: "阶段性交付说明",
            externalUrl: null,
            description: "本版本的交付范围说明",
          },
        ],
      },
    ];
    expect(ProjectAiOutputSchema.parse({ candidates }).candidates).toHaveLength(
      9
    );
  });
});
