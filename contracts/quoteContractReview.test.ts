import { describe, expect, it } from "vitest";

import {
  ContractReviewAnnotationSchema,
  annotationAuthorColor,
  appendSuggestion,
  locateQuote,
  mergeReviewAnnotations,
  replaceQuote,
  sortReviewAnnotations,
  stableAnnotationHash,
  withReviewAuthor,
} from "./quoteContractReview";

describe("合同批注原文定位", () => {
  it("精确匹配并按 occurrence 定位重复占位符", () => {
    const text = "服务期限为 ________ 起至 ________ 止。";
    const first = locateQuote(text, "________", 0);
    const second = locateQuote(text, "________", 1);
    const firstIndex = text.indexOf("________");
    const secondIndex = text.indexOf("________", firstIndex + 8);
    expect(first).toMatchObject({ start: firstIndex, end: firstIndex + 8, occurrence: 0 });
    expect(second).toMatchObject({ start: secondIndex, end: secondIndex + 8, occurrence: 1 });
    expect(locateQuote(text, "________", 2)).toBeNull();
  });

  it("空白差异不影响定位，返回的是原文切片", () => {
    const text = "付款节点为签订后 30 日内 30%，验收后 60%。";
    const location = locateQuote(text, "签订后30日内30%", 0);
    expect(location).not.toBeNull();
    expect(text.slice(location!.start, location!.end)).toBe("签订后 30 日内 30%");
  });

  it("替换后返回建议文字的新 occurrence，可再次定位用于撤销", () => {
    const text = "付款节点为签订后 30 日内 30%，验收后 60%。";
    const result = replaceQuote(text, "签订后 30 日内 30%", "签订后 30 日内 20%");
    expect(result?.text).toContain("20%");
    expect(result?.text).not.toContain("30 日内 30%");
    const undoLocation = locateQuote(result!.text, "签订后 30 日内 20%", result!.occurrence);
    expect(undoLocation).not.toBeNull();
  });

  it("重复建议文字用 occurrence 区分，避免撤销撤错位置", () => {
    const text = "甲方同意，乙方同意。";
    const first = replaceQuote(text, "同意", "书面同意", 0);
    const second = replaceQuote(first!.text, "同意", "书面同意", 1);
    expect(second).not.toBeNull();
    const undoSecond = locateQuote(second!.text, "书面同意", second!.occurrence);
    expect(undoSecond).not.toBeNull();
    expect(second!.text.slice(undoSecond!.start, undoSecond!.end)).toBe("书面同意");
  });

  it("条款级建议追加到末尾，并可定位撤销", () => {
    const result = appendSuggestion("第七章 违约责任：按日计罚。", "并增加累计罚金不超过合同总额 20% 的封顶。");
    expect(result.text.endsWith("封顶。")).toBe(true);
    expect(locateQuote(result.text, "并增加累计罚金不超过合同总额 20% 的封顶。", result.occurrence)).not.toBeNull();
  });

  it("批注 schema 拒绝空问题说明和未知条款", () => {
    expect(() => ContractReviewAnnotationSchema.parse({
      id: "a1", clauseKey: "payment", severity: "must-fix", quote: "", advice: "",
    })).toThrow();
    expect(() => ContractReviewAnnotationSchema.parse({
      id: "a1", clauseKey: "unknown", severity: "must-fix", quote: "", advice: "问题",
    })).toThrow();
  });
});

describe("合同批注人与多人合并", () => {
  const author = (userId: number, name: string) => ({ userId, name, colorKey: annotationAuthorColor(userId) });
  const annotation = (overrides: Record<string, unknown>) => ContractReviewAnnotationSchema.parse({
    id: "a1", clauseKey: "serviceTerm", severity: "must-fix", quote: "________", occurrence: 0,
    advice: "服务期限未填写", suggestion: "", ...overrides,
  });

  it("批注人颜色按 userId 固定分配且可重复", () => {
    expect(annotationAuthorColor(1)).toBe("amber");
    expect(annotationAuthorColor(7)).toBe("amber");
    expect(annotationAuthorColor(2)).not.toBe(annotationAuthorColor(1));
  });

  it("同一问题的多人批注合并成一条，作者全部保留", () => {
    const merged = mergeReviewAnnotations([
      annotation({ id: "a", authors: [author(1, "张三")], suggestion: "自双方签署之日起算" }),
      annotation({ id: "b", severity: "suggest", authors: [author(2, "李四")], suggestion: "" }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].authors.map(item => item.name)).toEqual(["张三", "李四"]);
    expect(merged[0].severity).toBe("must-fix");
    expect(merged[0].suggestion).toBe("自双方签署之日起算");
    expect(merged[0].id).toBe(`merged-${stableAnnotationHash(["serviceTerm", "________", 0, "服务期限未填写"].join("\u001f"))}`);
  });

  it("不同问题不合并；任一作者是旧版本时合并结果不算旧版本", () => {
    const merged = mergeReviewAnnotations([
      annotation({ id: "a", authors: [author(1, "张三")], stale: true }),
      annotation({ id: "b", authors: [author(2, "李四")], stale: false }),
      annotation({ id: "c", advice: "付款节点缺失", authors: [author(3, "王五")], stale: true }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.find(item => item.advice.includes("服务期限"))?.stale).toBe(false);
  });

  it("给整份审查结果盖作者并生成稳定合并 id", () => {
    const result = withReviewAuthor({
      source: "ai-model",
      sections: {
        conclusion: "服务期限未填写。", mustFix: [], missing: [], nextSteps: [],
        annotations: [annotation({ id: "a" })],
      },
      agentLatencyMs: null,
    }, author(1, "张三"));
    expect(result.author).toMatchObject({ userId: 1, name: "张三", colorKey: annotationAuthorColor(1) });
    expect(result.sections.annotations[0].authors[0]).toMatchObject({ userId: 1, name: "张三" });
    expect(result.sections.annotations[0].id).toMatch(/^merged-[0-9a-f]{8}$/);
  });

  it("多人合并后按条款、位置、严重度排序", () => {
    const sorted = sortReviewAnnotations([
      annotation({ id: "x", clauseKey: "payment", advice: "付款节点缺失", quote: "", severity: "suggest" }),
      annotation({ id: "y", clauseKey: "serviceTerm", advice: "第二处日期空白", quote: "________", occurrence: 1 }),
      annotation({ id: "z", clauseKey: "serviceTerm", advice: "第一处日期空白", quote: "________", occurrence: 0 }),
    ]);
    expect(sorted.map(item => item.id)).toEqual(["z", "y", "x"]);
  });
});
