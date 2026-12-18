import { describe, expect, it } from "vitest";
import type { VisitSummary } from "@contracts/visitAnalysis";
import { buildVisitAnalysisSnapshot } from "../../domain/customer/visitAnalysisHistory";
import { buildCandidateReviewRows } from "../../src/features/knowledge-pack/candidateRows";

function summary(): VisitSummary {
  const commitment = {
    suggestedRole: "technical" as const, suggestedPriority: "normal" as const,
    suggestionReason: "合成建议", existingItemId: null, dueDate: null,
  };
  return {
    customerSnapshot: "合成客户", stageSuggestion: "继续核对",
    newNeeds: [{ content: "保留编号", evidence: { quote: "需要编号" } }],
    attitudeChanges: [{ person: "合成联系人", change: "愿意试用", evidence: { quote: "愿意试用" } }],
    riskSignals: [{ content: "系统停用", evidence: { quote: "系统六月停用" } }],
    commitments: {
      byCustomer: [
        { ...commitment, content: "提供样例", evidence: { quote: "客户提供样例" } },
        { ...commitment, content: "提供清单", evidence: { quote: "客户提供清单" }, existingItemId: 17 },
      ],
      byUs: [{ ...commitment, content: "回复方案", evidence: { quote: "我方回复方案" } }],
    },
  };
}

function analysisFor(generatedSummary = summary()) {
  const snapshot = buildVisitAnalysisSnapshot({
    version: 7,
    content: "需要编号。愿意试用。系统六月停用。客户提供样例。客户提供清单。我方回复方案。",
  }, generatedSummary, null);
  return { summaryId: 41, analysisVersion: 3, generatedSummary, candidates: snapshot.candidates };
}

describe("fixed analysis candidate rows", () => {
  it("preserves all four categories, fixed identities, generated paths and original values", () => {
    const analysis = analysisFor();
    const before = structuredClone(analysis);
    const rows = buildCandidateReviewRows(analysis, structuredClone(analysis.generatedSummary));
    expect(rows.map(row => [row.summaryId, row.analysisVersion, row.candidate.id, row.originPath])).toEqual([
      [41, 3, "need:0", ["newNeeds", 0]],
      [41, 3, "attitude:0", ["attitudeChanges", 0]],
      [41, 3, "risk:0", ["riskSignals", 0]],
      [41, 3, "commitment:customer:0", ["commitments", "byCustomer", 0]],
      [41, 3, "commitment:customer:1", ["commitments", "byCustomer", 1]],
      [41, 3, "commitment:us:0", ["commitments", "byUs", 0]],
    ]);
    rows.forEach((row, index) => {
      expect(row.candidate).toBe(analysis.candidates[index]);
      expect(row.current).toEqual({ status: "available", path: row.originPath, value: row.generatedValue });
    });
    expect(rows[1].generatedValue).toEqual({ category: "attitude", content: "愿意试用", person: "合成联系人" });
    expect(rows[4].existingItemId).toBe(17);
    expect(analysis).toEqual(before);
  });

  it("matches edited and shifted entries by unique original sources after removal and manual addition", () => {
    const analysis = analysisFor();
    const current = structuredClone(analysis.generatedSummary);
    const kept = { ...current.commitments.byCustomer[1], content: "人工核对清单", dueDate: "2026-12-24" };
    current.commitments.byCustomer = [kept, { ...kept, content: "人工新增", evidence: { quote: "人工说明" }, existingItemId: null }];
    const before = structuredClone(current);
    const rows = buildCandidateReviewRows(analysis, current);
    expect(rows[3].current).toEqual({ status: "unavailable", reason: "missing" });
    expect(rows[4]).toMatchObject({
      candidate: { id: "commitment:customer:1", content: "提供清单" },
      originPath: ["commitments", "byCustomer", 1], existingItemId: 17,
      current: {
        status: "available", path: ["commitments", "byCustomer", 0],
        value: { category: "commitment", content: "人工核对清单", owner: "customer", dueDate: "2026-12-24" },
      },
    });
    expect(rows.some(row => row.current.status === "available" && row.current.value.content === "人工新增")).toBe(false);
    expect(current).toEqual(before);
  });

  it("retains the generated identity when a uniquely sourced commitment changes owner", () => {
    const analysis = analysisFor();
    const current = structuredClone(analysis.generatedSummary);
    const moved = current.commitments.byCustomer.pop()!;
    current.commitments.byUs.push({ ...moved, content: "改由我方提供清单" });
    const row = buildCandidateReviewRows(analysis, current)[4];
    expect(row.candidate.id).toBe("commitment:customer:1");
    expect(row.generatedValue).toMatchObject({ owner: "customer" });
    expect(row.current).toMatchObject({
      status: "available", path: ["commitments", "byUs", 1],
      value: { owner: "us", content: "改由我方提供清单" },
    });
  });

  it("requires both sides to be unique and refuses a copied source in a manual row", () => {
    const analysis = analysisFor();
    const current = structuredClone(analysis.generatedSummary);
    current.commitments.byCustomer.push({ ...current.commitments.byCustomer[0], content: "手工复制的另一条" });
    expect(buildCandidateReviewRows(analysis, current)[3].current).toEqual({ status: "unavailable", reason: "ambiguous" });
  });

  it("does not use current indexes for edited generated entries sharing the same source", () => {
    const generated = summary();
    generated.commitments.byCustomer[1] = { ...generated.commitments.byCustomer[0], content: "另一项原候选" };
    const analysis = analysisFor(generated);
    const current = structuredClone(generated);
    current.commitments.byCustomer[0].content = "受控标量编辑";
    expect(buildCandidateReviewRows(analysis, current).slice(3, 5).map(row => row.current)).toEqual([
      { status: "unavailable", reason: "ambiguous" },
      { status: "unavailable", reason: "ambiguous" },
    ]);
    const known = new Map([
      ["commitment:customer:0", ["commitments", "byCustomer", 0]],
      ["commitment:customer:1", ["commitments", "byCustomer", 1]],
    ]);
    const rows = buildCandidateReviewRows(analysis, current, known);
    expect(rows[3].current).toMatchObject({ status: "available", value: { content: "受控标量编辑" } });
    expect(rows[4].current).toMatchObject({ status: "available", value: { content: "另一项原候选" } });
  });

  it("rejects two session origins claiming one current slot", () => {
    const analysis = analysisFor();
    const current = structuredClone(analysis.generatedSummary);
    current.customerSnapshot = "本次修改";
    const known = new Map([
      ["commitment:customer:0", ["commitments", "byCustomer", 0]],
      ["commitment:customer:1", ["commitments", "byCustomer", 0]],
    ]);
    expect(buildCandidateReviewRows(analysis, current, known).slice(3, 5).map(row => row.current)).toEqual([
      { status: "unavailable", reason: "ambiguous" },
      { status: "unavailable", reason: "ambiguous" },
    ]);
  });

  it("checks the original existing-item hint and refuses a stale session path", () => {
    const analysis = analysisFor();
    const current = structuredClone(analysis.generatedSummary);
    current.commitments.byCustomer[1].existingItemId = 99;
    expect(buildCandidateReviewRows(analysis, current)[4].current).toEqual({ status: "unavailable", reason: "missing" });
    const known = new Map([["commitment:customer:1", ["commitments", "byCustomer", 0]]]);
    expect(buildCandidateReviewRows(analysis, current, known)[4].current).toEqual({ status: "unavailable", reason: "untracked_edit" });
  });

  it("keeps original source details when the current form fails its schema", () => {
    const analysis = analysisFor();
    const rows = buildCandidateReviewRows(analysis, null);
    expect(rows).toHaveLength(analysis.candidates.length);
    expect(rows[4]).toMatchObject({ candidate: analysis.candidates[4], generatedValue: { content: "提供清单" }, existingItemId: 17 });
    expect(rows.every(row => row.current.status === "unavailable" && row.current.reason === "untracked_edit")).toBe(true);
  });

  it("validates fixed IDs and original business values before associating edited values", () => {
    const analysis = analysisFor();
    analysis.candidates[0] = { ...analysis.candidates[0], id: "need:00" };
    analysis.candidates[1] = { ...analysis.candidates[1], content: "不属于原槽位的内容" };
    const rows = buildCandidateReviewRows(analysis, analysis.generatedSummary);
    expect(rows[0]).toMatchObject({ originPath: null, current: { status: "unavailable", reason: "untracked_edit" } });
    expect(rows[1].current).toEqual({ status: "unavailable", reason: "untracked_edit" });
  });

  it("rejects duplicate fixed IDs and keeps analyses without candidates empty", () => {
    const analysis = analysisFor();
    analysis.candidates.push(analysis.candidates[0]);
    const rows = buildCandidateReviewRows(analysis, analysis.generatedSummary);
    expect(rows[0].current).toEqual({ status: "unavailable", reason: "ambiguous" });
    expect(rows.at(-1)?.current).toEqual({ status: "unavailable", reason: "ambiguous" });
    expect(buildCandidateReviewRows({ ...analysis, candidates: [] }, null)).toEqual([]);
  });
});
