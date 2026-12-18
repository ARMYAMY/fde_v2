import { describe, expect, it } from "vitest";
import type { VisitSummary } from "@contracts/visitAnalysis";
import { buildVisitAnalysisSnapshot, locateVisitAnalysisCitation } from "../../domain/customer/visitAnalysisHistory";

function summaryFor(quote: string): VisitSummary {
  const commitment = {
    suggestedRole: "technical" as const, suggestedPriority: "normal" as const,
    suggestionReason: "合成建议", existingItemId: null, evidence: { quote },
  };
  return {
    customerSnapshot: "合成客户摘要",
    newNeeds: [{ content: "保留订单编号", evidence: { quote } }],
    attitudeChanges: [{ person: "合成联系人", change: "愿意试用", evidence: { quote } }],
    riskSignals: [{ content: "旧系统将停用", evidence: { quote } }],
    commitments: {
      byCustomer: [{ ...commitment, content: "提供样例", dueDate: null }],
      byUs: [{ ...commitment, content: "回复方案", dueDate: "2026-12-15" }],
    },
    stageSuggestion: "核对范围",
  };
}

describe("visit analysis snapshot rules", () => {
  const sharedPrefix = "同一前缀".repeat(15);

  it.each([
    { name: "complete quote longer than 60 UTF-16 units", quote: `${sharedPrefix}客户提供验收清单`, prefix: "前言", suffix: "。" },
    { name: "distinct suffix after a shared 60-unit prefix", quote: `${sharedPrefix}新结论`, prefix: `${sharedPrefix}旧结论。\r\n`, suffix: "。" },
    { name: "exact surrounding punctuation", quote: "“客户同意提供清单。”", prefix: "前言", suffix: "结语" },
    { name: "CRLF and astral Unicode inside and before the quote", quote: "设备😀\r\n由客户验收", prefix: "前言🙂\r\n  ", suffix: "。\r\n" },
  ])("shares one full exact citation for snapshot candidates: $name", ({ quote, prefix, suffix }) => {
    const material = { version: 9, content: prefix + quote + suffix };
    const expected = { materialVersion: 9, quote, start: prefix.length, end: prefix.length + quote.length };
    expect(locateVisitAnalysisCitation(material, quote)).toEqual(expected);
    const snapshot = buildVisitAnalysisSnapshot(material, summaryFor(quote), null);
    expect(snapshot.candidates).toHaveLength(5);
    for (const candidate of snapshot.candidates) expect(candidate.evidence).toEqual(expected);
    expect(material.content.slice(expected.start, expected.end)).toBe(quote);
  });

  it("preserves candidate identities, categories and exact UTF-16 evidence for the selected version", () => {
    const quote = "保留 📝 订单编号";
    const material = { version: 7, content: `前言😀\r\n  ${quote}。\r\n` };
    const summary = summaryFor(quote);
    const delta = { changes: ["当时的变化"] };
    const snapshot = buildVisitAnalysisSnapshot(material, summary, delta);
    expect(snapshot.summary).toEqual(summary);
    expect(snapshot.delta).toEqual(delta);
    expect(snapshot.candidates.map(({ id, category, content }) => ({ id, category, content }))).toEqual([
      { id: "need:0", category: "need", content: "保留订单编号" },
      { id: "attitude:0", category: "attitude", content: "愿意试用" },
      { id: "risk:0", category: "risk", content: "旧系统将停用" },
      { id: "commitment:customer:0", category: "commitment", content: "提供样例" },
      { id: "commitment:us:0", category: "commitment", content: "回复方案" },
    ]);
    expect(snapshot.candidates[1]).toMatchObject({ person: "合成联系人" });
    expect(snapshot.candidates.slice(3)).toMatchObject([
      { owner: "customer", dueDate: null },
      { owner: "us", dueDate: "2026-12-15" },
    ]);
    for (const candidate of snapshot.candidates) {
      expect(candidate.evidence).toEqual({ materialVersion: 7, quote, start: 8, end: 18 });
      const { start, end } = candidate.evidence!;
      expect(material.content.slice(start, end)).toBe(quote);
    }
    expect(buildVisitAnalysisSnapshot(material, summary, delta)).toEqual(snapshot);
  });

  it.each([
    ["", "合成原文"],
    ["未出现的引文", "合成原文"],
    ["重复", "重复。重复"],
    ["哈哈", "哈哈哈"],
    ["订单 编号", "订单编号"],
    ["“客户同意提供清单。”", "客户同意提供清单。"],
    ["第一行\n第二行", "第一行\r\n第二行"],
  ])("leaves uncertain evidence unlocated: %j in %j", (quote, content) => {
    const material = { version: 2, content };
    expect(locateVisitAnalysisCitation(material, quote)).toBeNull();
    const snapshot = buildVisitAnalysisSnapshot(material, summaryFor(quote), null);
    expect(snapshot.delta).toBeNull();
    expect(snapshot.candidates).toHaveLength(5);
    expect(snapshot.candidates.every(candidate => candidate.evidence === null)).toBe(true);
  });

  it("keeps an empty analysis empty", () => {
    const summary: VisitSummary = {
      customerSnapshot: "无变化", newNeeds: [], attitudeChanges: [], riskSignals: [],
      commitments: { byCustomer: [], byUs: [] }, stageSuggestion: "继续跟进",
    };
    expect(buildVisitAnalysisSnapshot({ version: 1, content: "无新增候选" }, summary, null))
      .toEqual({ summary, delta: null, candidates: [] });
  });
});
