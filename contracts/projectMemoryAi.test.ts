import { describe, expect, it } from "vitest";
import { ProjectAiOutputSchema } from "./projectMemoryAi";

describe("five project memory candidate types", () => {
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
    ];
    expect(ProjectAiOutputSchema.parse({ candidates }).candidates).toHaveLength(
      5
    );
  });
});
