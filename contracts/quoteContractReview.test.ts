import { describe, expect, it } from "vitest";

import {
  ContractReviewAnnotationSchema,
  appendSuggestion,
  locateQuote,
  replaceQuote,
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
