import { describe, expect, it } from "vitest";
import type { VisitSummary } from "@contracts/visitAnalysis";
import type { VisitAnalysisCandidate } from "@contracts/visitAnalysisHistory";
import {
  commitmentPayload,
  commitmentSlot,
  matchesOriginalCommitment,
  preservesReviewSources,
  validCommitmentDate,
} from "../../domain/customer/commitmentAcceptance";

function summary(): VisitSummary {
  const shared = {
    suggestedRole: "technical" as const, suggestedPriority: "normal" as const,
    suggestionReason: "合成建议", existingItemId: null,
  };
  return {
    customerSnapshot: "生成时的客户摘要", newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对",
    commitments: {
      byCustomer: [
        { ...shared, content: "提供验收清单", dueDate: "2028-02-29", evidence: { quote: "客户承诺提供验收清单" } },
        { ...shared, content: "提交部署范围", dueDate: null, existingItemId: 17, evidence: { quote: "客户承诺提交部署范围" } },
      ],
      byUs: [{ ...shared, content: "回复联调方案", dueDate: null, evidence: { quote: "我方回复联调方案" } }],
    },
  };
}

function originalCandidate(): Extract<VisitAnalysisCandidate, { category: "commitment" }> {
  return {
    id: "commitment:customer:0", category: "commitment", content: "提供验收清单", owner: "customer", dueDate: "2028-02-29",
    evidence: { materialVersion: 3, quote: "客户承诺提供验收清单", start: 4, end: 15 },
  };
}

describe("fixed commitment slot identity", () => {
  it("resolves each owner and index against its original generated array", () => {
    const generated = summary();
    expect(commitmentSlot(generated, "commitment:customer:0"))
      .toEqual({ owner: "customer", entry: generated.commitments.byCustomer[0] });
    expect(commitmentSlot(generated, "commitment:customer:1"))
      .toEqual({ owner: "customer", entry: generated.commitments.byCustomer[1] });
    expect(commitmentSlot(generated, "commitment:us:0"))
      .toEqual({ owner: "us", entry: generated.commitments.byUs[0] });
  });

  it.each([
    "", "need:0", "commitment:other:0", "commitment:customer:-1", "commitment:customer:01",
    "commitment:customer:1.0", "commitment:customer:2", "commitment:us:1", "commitment:customer:999999999999999999999999",
  ])("rejects an invalid or missing slot %j", id => {
    expect(commitmentSlot(summary(), id)).toBeNull();
    expect(commitmentPayload(summary(), id)).toBeNull();
  });

  it("verifies generated content, owner, date and the exact source quote", () => {
    const generated = summary();
    const candidate = originalCandidate();
    expect(matchesOriginalCommitment(generated, candidate)).toBe(true);
    expect(matchesOriginalCommitment(generated, { ...candidate, owner: "us" })).toBe(false);
    expect(matchesOriginalCommitment(generated, { ...candidate, content: "后来修改的清单" })).toBe(false);
    expect(matchesOriginalCommitment(generated, { ...candidate, dueDate: null })).toBe(false);
    expect(matchesOriginalCommitment(generated, { ...candidate, id: "commitment:customer:9" })).toBe(false);
    expect(matchesOriginalCommitment(generated, { ...candidate, evidence: { ...candidate.evidence!, quote: "不同依据" } })).toBe(false);
    expect(matchesOriginalCommitment(generated, { id: candidate.id, category: "need", content: candidate.content, evidence: null })).toBe(false);
    expect(matchesOriginalCommitment(generated, { ...candidate, evidence: null })).toBe(true);
  });
});

describe("fixed review source preservation", () => {
  it("permits scalar edits while preserving the original slots, evidence and target identity", () => {
    const generated = summary();
    const before = structuredClone(generated);
    const edited = structuredClone(generated);
    edited.customerSnapshot = "人工核对的摘要";
    edited.commitments.byCustomer[0].content = "人工核对的清单范围";
    edited.commitments.byCustomer[0].dueDate = "2028-03-01";
    edited.commitments.byCustomer[0].suggestedPriority = "high";
    expect(preservesReviewSources(generated, edited)).toBe(true);
    expect(preservesReviewSources(generated, structuredClone(generated))).toBe(true);
    expect(generated).toEqual(before);
  });

  it.each(["quote", "target", "remove", "append", "reorder", "move_owner"] as const)("rejects a changed %s source identity", change => {
    const generated = summary();
    const edited = structuredClone(generated);
    if (change === "quote") edited.commitments.byCustomer[0].evidence.quote = "新引文";
    if (change === "target") edited.commitments.byCustomer[1].existingItemId = 18;
    if (change === "remove") edited.commitments.byCustomer.pop();
    if (change === "append") edited.commitments.byCustomer.push(structuredClone(edited.commitments.byCustomer[0]));
    if (change === "reorder") edited.commitments.byCustomer.reverse();
    if (change === "move_owner") edited.commitments.byUs.push(edited.commitments.byCustomer.pop()!);
    expect(preservesReviewSources(generated, edited)).toBe(false);
  });

  it("rejects a missing structured container and a non-array replacement", () => {
    const generated = summary();
    expect(preservesReviewSources(generated, null)).toBe(false);
    expect(preservesReviewSources(generated, { ...generated, commitments: [] })).toBe(false);
    expect(preservesReviewSources(generated, { ...generated, commitments: { ...generated.commitments, byCustomer: {} } })).toBe(false);
    expect(preservesReviewSources(generated, { ...generated, commitments: { ...generated.commitments, byCustomer: null } })).toBe(false);
    expect(preservesReviewSources({ evidence: { quote: "固定引文" } }, { evidence: null })).toBe(false);
    expect(preservesReviewSources({ existingItemId: null }, { existingItemId: 17 })).toBe(false);
  });
});

describe("final commitment payload and date", () => {
  it("constructs the typed payload from final values while retaining the slot owner", () => {
    const edited = summary();
    edited.commitments.byCustomer[0] = {
      ...edited.commitments.byCustomer[0], content: "  最终确认的清单范围 \n", dueDate: "2028-03-02",
      suggestedRole: "customer_owner", suggestedPriority: "high", suggestionReason: "人工核对建议",
    };
    const before = structuredClone(edited);
    expect(commitmentPayload(edited, "commitment:customer:0")).toEqual({
      type: "action_item", version: 1, content: "最终确认的清单范围", owner: "customer", dueDate: "2028-03-02",
      suggestedRole: "customer_owner", suggestedPriority: "high", suggestionReason: "人工核对建议",
    });
    expect(commitmentPayload(edited, "commitment:us:0")).toMatchObject({ owner: "us", dueDate: null, content: "回复联调方案" });
    expect(edited).toEqual(before);
  });

  it.each([null, "2028-02-29", "2000-02-29", "2027-12-31"])("accepts a calendar date or an absent date %j", value => {
    expect(validCommitmentDate(value)).toBe(true);
  });

  it.each([
    "", " ", "下周三", "2027-02-29", "1900-02-29", "2028-02-30", "2028-13-01", "2028-00-10",
    "2028-01-00", "2028-1-02", "2028-03-02T00:00:00Z", " 2028-03-02", "2028-03-02 ",
  ])("rejects an invalid, relative or non-calendar date %j", value => {
    expect(validCommitmentDate(value)).toBe(false);
  });
});
