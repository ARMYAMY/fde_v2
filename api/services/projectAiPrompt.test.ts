import { describe, expect, it } from "vitest";
import {
  pendingRequirementContext,
  PROJECT_AI_PROMPT_VERSION,
  PROJECT_PLAN_ORGANIZATION_RULES,
  PROJECT_REQUIREMENT_ORGANIZATION_RULES,
} from "./projectAiPrompt";

describe("business-level requirement organization prompt", () => {
  it("bounds comparison context without changing stored input payloads", () => {
    const rows = Array.from({ length: 200 }, (_, id) => ({
      id,
      aiRunId: 1,
      sourceDocumentId: 1,
      payloadJson: {
        title: "历史业务能力",
        customerStatement: "完整历史规则".repeat(1000),
      },
    }));
    const original = JSON.stringify(rows);
    const context = pendingRequirementContext(rows);
    expect(context.length).toBeGreaterThan(0);
    expect(context.length).toBeLessThan(rows.length);
    expect(JSON.stringify(context).length).toBeLessThan(24_100);
    expect(JSON.stringify(rows)).toBe(original);
  });
  it("groups independently verifiable capabilities without dropping rules or imposing a row cap", () => {
    expect(PROJECT_AI_PROMPT_VERSION).toBe("project-assistant-candidates-v5");
    for (const rule of [
      "可独立验收",
      "customerStatement",
      "业务规则",
      "验收条件",
      "不设固定需求条数",
      "没有新信息的板块返回零条",
      "不是本项目事实",
    ])
      expect(PROJECT_REQUIREMENT_ORGANIZATION_RULES).toContain(rule);
  });

  it("treats pending candidates as unconfirmed context, not formal targets or automatic merges", () => {
    for (const rule of [
      "不是正式事实",
      "pendingCandidateId",
      "绝不能填入targetEntityId",
      "不自动合并或删除历史数据",
    ])
      expect(PROJECT_REQUIREMENT_ORGANIZATION_RULES).toContain(rule);
  });

  it("only supplies comparison fields from historical requirement suggestions", () => {
    expect(
      pendingRequirementContext([
        {
          id: 7,
          aiRunId: 2,
          sourceDocumentId: 3,
          payloadJson: {
            title: "结构化输出",
            customerStatement: "规则与验收条件",
            evidenceQuote: "private quote",
            evidenceLocator: { start: 0 },
            arbitrary: "not context",
          },
        },
      ])
    ).toEqual([
      {
        pendingCandidateId: 7,
        aiRunId: 2,
        sourceDocumentId: 3,
        title: "结构化输出",
        customerStatement: "规则与验收条件",
        reviewStatus: "pending_not_formal",
      },
    ]);
  });

  it("requires every numbered phase and every task phase link", () => {
    for (const rule of [
      "每个一级编号阶段",
      "必须",
      "plan_phase",
      "phaseCandidateKey",
      "不得留空",
      "不把多个一级阶段合并",
      "projects.stageId",
      "必须按本规则输出项目计划",
    ])
      expect(PROJECT_PLAN_ORGANIZATION_RULES).toContain(rule);
  });
});
