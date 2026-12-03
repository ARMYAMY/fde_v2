import { describe, expect, it } from "vitest";
import {
  extractKnowledgeTerms,
  parseStalledDays,
  routeKnowledgeQuery,
} from "./knowledgePolicy";

describe("knowledge query routing", () => {
  it("routes exact database questions to SQL", () => {
    expect(routeKnowledgeQuery("哪些任务逾期了")).toEqual({
      routeType: "sql",
      intent: "overdue_tasks",
    });
  });

  it("routes filtered analysis questions to hybrid", () => {
    expect(routeKnowledgeQuery("哪些客户超过30天没推进？什么原因？")).toEqual({
      routeType: "hybrid",
      intent: "stalled_customers",
    });
  });

  it("routes qualitative questions to RAG", () => {
    expect(routeKnowledgeQuery("客户对数据安全有什么顾虑")).toEqual({
      routeType: "rag",
      intent: null,
    });
  });

  it("parses bounded stalled days", () => {
    expect(parseStalledDays("超过45天没拜访")).toBe(45);
    expect(parseStalledDays("超过一个月没推进")).toBe(30);
    expect(parseStalledDays("超过999天没推进")).toBe(365);
  });

  it("extracts useful Chinese and latin search terms", () => {
    const terms = extractKnowledgeTerms("客户对数据安全和 POC 有什么顾虑？");
    expect(terms).toContain("数据安全");
    expect(terms).toContain("顾虑");
    expect(terms).toContain("poc");
  });

  it("splits long CJK segments into trigram terms for FTS", () => {
    const terms = extractKnowledgeTerms("演示制造企业最关心什么 AI 能力？");
    // 完整长片段无法命中 trigram FTS，必须切出“云汉芯”等子词
    expect(terms).toContain("云汉芯");
    expect(terms).toContain("汉芯城");
    expect(terms.every(term => term !== "演示制造企业最关心")).toBe(true);
  });
});
