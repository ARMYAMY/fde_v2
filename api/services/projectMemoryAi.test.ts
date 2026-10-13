import { describe, expect, it } from "vitest";
import { ProjectAiCandidateSchema } from "@contracts/projectMemoryAi";
import {
  candidateDedupeKey,
  candidateReviewPayload,
  quoteExists,
} from "./projectMemoryAi";

const requirement = {
  type: "requirement" as const,
  version: 1 as const,
  sourceDocumentId: 9,
  evidenceQuote: "邮件中未出现的字段留空，不填、不猜测。",
  evidenceLocator: { kind: "docx" as const, paragraph: 12, start: 20, end: 41 },
  title: "缺失字段保持为空",
  customerStatement: "邮件中未出现的字段留空",
  businessValue: "避免模型编造业务数据",
  priority: "high" as const,
};

describe("project AI candidate contracts", () => {
  it("accepts a typed requirement with traceable evidence", () => {
    expect(ProjectAiCandidateSchema.parse(requirement)).toEqual(requirement);
  });

  it("rejects candidates without evidence", () => {
    expect(
      ProjectAiCandidateSchema.safeParse({ ...requirement, evidenceQuote: "" })
        .success
    ).toBe(false);
  });

  it("uses deterministic normalization without semantic merging", () => {
    expect(candidateDedupeKey(1, requirement)).toBe(
      candidateDedupeKey(1, {
        ...requirement,
        evidenceQuote: "  邮件中未出现的字段留空，不填、不猜测。  ",
      })
    );
    expect(candidateDedupeKey(1, requirement)).not.toBe(
      candidateDedupeKey(1, { ...requirement, evidenceQuote: "缺失字段为空" })
    );
  });

  it("does not let model-generated dependency keys break retry deduplication", () => {
    expect(
      candidateDedupeKey(1, {
        ...requirement,
        candidateKey: "req-a",
        dependsOnKeys: ["phase-a"],
      })
    ).toBe(
      candidateDedupeKey(1, {
        ...requirement,
        candidateKey: "req-b",
        dependsOnKeys: ["phase-b"],
      })
    );
  });

  it("drops model claims that cannot be located in source text", () => {
    expect(
      quoteExists(
        "要求：邮件中未出现的字段留空，不填、不猜测。",
        requirement.evidenceQuote
      )
    ).toBe(true);
    expect(quoteExists("要求按JSON返回", requirement.evidenceQuote)).toBe(
      false
    );
  });

  it("keeps evidence out of the default review card payload", () => {
    const display = candidateReviewPayload(requirement);
    expect(display).not.toHaveProperty("evidenceQuote");
    expect(display).not.toHaveProperty("evidenceLocator");
    expect(display.title).toBe("缺失字段保持为空");
  });

  it("validates delivery drafts without accepting fabricated delivery facts", () => {
    const parsed = ProjectAiCandidateSchema.parse({
      type: "delivery_draft",
      version: 1,
      sourceDocumentId: 9,
      evidenceQuote: "本阶段交付字段提取优化版和使用说明。",
      evidenceLocator: { kind: "docx", paragraph: 18, start: 80, end: 99 },
      versionNo: "V0.2",
      name: "字段提取优化版",
      scope: "字段提取优化和使用说明",
      plannedReleaseDate: null,
      knownIssues: null,
      requirementCandidateKeys: [],
      requirementIds: [],
      artifacts: [
        {
          artifactType: "document",
          name: "使用说明",
          externalUrl: null,
          description: null,
        },
      ],
      testResult: "全部通过",
      deploymentUrl: "https://example.invalid",
      acceptanceConclusion: "客户已验收",
    });
    expect(parsed.type).toBe("delivery_draft");
    expect(parsed).not.toHaveProperty("testResult");
    expect(parsed).not.toHaveProperty("deploymentUrl");
    expect(parsed).not.toHaveProperty("acceptanceConclusion");
  });
});
