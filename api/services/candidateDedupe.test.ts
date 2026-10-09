import { describe, expect, it } from "vitest";
import type { ActionItemCandidatePayload } from "@contracts/visitAnalysis";
import { makeCandidateDedupeKey } from "./candidateDedupe";

const payload: ActionItemCandidatePayload = {
  type: "action_item",
  version: 1,
  content: "准备  PoC 方案",
  owner: "us",
  dueDate: null,
  suggestedRole: "technical",
  suggestedPriority: "high",
  suggestionReason: "需要技术验证",
};

function key(overrides: Partial<Parameters<typeof makeCandidateDedupeKey>[0]> = {}) {
  return makeCandidateDedupeKey({
    sourceVisitId: 8,
    candidateType: "action_item",
    operation: "create",
    targetEntityId: null,
    payload,
    evidenceQuote: "我们下周准备 PoC 方案",
    evidenceStart: 10,
    evidenceEnd: 24,
    ...overrides,
  });
}

describe("candidate deterministic dedupe", () => {
  it("collapses harmless unicode and whitespace differences", () => {
    expect(
      key({ payload: { ...payload, content: " 准备 PｏC 方案 " } })
    ).toBe(key());
  });

  it("keeps similar statements from different evidence locations", () => {
    expect(key({ evidenceStart: 30, evidenceEnd: 44 })).not.toBe(key());
  });

  it("keeps create and attach-evidence operations separate", () => {
    expect(key({ operation: "attach_evidence", targetEntityId: 3 })).not.toBe(key());
  });
});

