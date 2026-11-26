import { beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";

import {
  ContractReviewAnnotationSchema,
  annotationAuthorColor,
  stableAnnotationHash,
  type ContractAiReviewResult,
} from "@contracts/quoteContractReview";
import type { ContractActor } from "./quoteContractService";

let sqlite: Database.Database;
vi.mock("../queries/connection", () => ({
  getSqliteClient: () => sqlite,
  getDb: () => { throw new Error("not used"); },
}));
const getQuoteContract = vi.fn();
vi.mock("./quoteContractService", () => ({ getQuoteContract: (...args: unknown[]) => getQuoteContract(...args) }));

import { migrateQuoteContractAiReviews } from "./quoteContractReviewSchema";
import { loadContractAiReviewFeed, saveContractAiReview, updateContractAiReviewSuggestion } from "./quoteContractReviewStore";

const actor = (id: number, name: string): ContractActor => ({ id, role: "admin", username: name, realName: name });
const annotationId = (quote: string, advice: string) => `merged-${stableAnnotationHash(["serviceTerm", quote, 0, advice].join("\u001f"))}`;

function annotation(advice: string, suggestion = ""): ReturnType<typeof ContractReviewAnnotationSchema.parse> {
  return ContractReviewAnnotationSchema.parse({
    id: "a", clauseKey: "serviceTerm", severity: "must-fix", quote: "________", occurrence: 0, advice, suggestion,
  });
}

function result(advice: string, suggestion = ""): ContractAiReviewResult {
  return {
    source: "ai-model",
    sections: {
      conclusion: "服务期限未填写。",
      mustFix: [`服务期限及相关信息：${advice}`],
      missing: [],
      nextSteps: ["补齐占位符后复核。"],
      annotations: [annotation(advice, suggestion)],
    },
    agentLatencyMs: null,
  };
}

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec("CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE quote_contracts(id INTEGER PRIMARY KEY);");
  sqlite.prepare("INSERT INTO users(id) VALUES (1), (2)").run();
  sqlite.prepare("INSERT INTO quote_contracts(id) VALUES (1)").run();
  migrateQuoteContractAiReviews(sqlite);
  getQuoteContract.mockReset();
  getQuoteContract.mockResolvedValue({ editToken: "token-current", revisionNo: 1 });
});

describe("合同 AI 审查共享结果", () => {
  it("迁移可重复执行", () => {
    expect(() => migrateQuoteContractAiReviews(sqlite)).not.toThrow();
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM quote_contract_ai_reviews").get()).toEqual({ count: 0 });
  });

  it("两个用户的审查结果共存，同一问题合并为一条并保留两个作者", async () => {
    saveContractAiReview({ contractId: 1, actor: actor(2, "李四"), revisionNo: 1, editToken: "token-current", result: result("服务期限未填写") });
    saveContractAiReview({ contractId: 1, actor: actor(1, "张三"), revisionNo: 1, editToken: "token-current", result: result("服务期限未填写", "自签署之日起算") });
    const feed = await loadContractAiReviewFeed(actor(1, "张三"), 1);
    expect(feed.annotations).toHaveLength(1);
    expect(feed.annotations[0].authors.map(item => item.name)).toEqual(["张三", "李四"]);
    expect(feed.annotations[0].authors.map(item => item.colorKey)).toEqual([annotationAuthorColor(1), annotationAuthorColor(2)]);
    expect(feed.annotations[0].suggestion).toBe("自签署之日起算");
    expect(feed.reviewers).toHaveLength(2);
    expect(feed.primary?.author.name).toBe("张三");
  });

  it("不同问题分开显示，同一用户重新审查覆盖旧结果", async () => {
    saveContractAiReview({ contractId: 1, actor: actor(1, "张三"), revisionNo: 1, editToken: "token-current", result: result("服务期限未填写") });
    saveContractAiReview({
      contractId: 1, actor: actor(1, "张三"), revisionNo: 1, editToken: "token-current",
      result: { ...result("付款节点缺失"), sections: { ...result("付款节点缺失").sections, annotations: [informationAnnotation()] } },
    });
    const feed = await loadContractAiReviewFeed(actor(1, "张三"), 1);
    expect(feed.annotations).toHaveLength(1);
    expect(feed.annotations[0].advice).toBe("付款节点缺失");
    expect(feed.reviewers).toHaveLength(1);
  });

  it("合同版本已变化时保留结果并标记旧版本", async () => {
    saveContractAiReview({ contractId: 1, actor: actor(1, "张三"), revisionNo: 1, editToken: "token-old", result: result("服务期限未填写") });
    const feed = await loadContractAiReviewFeed(actor(1, "张三"), 1);
    expect(feed.primary?.stale).toBe(true);
    expect(feed.annotations[0].stale).toBe(true);
  });

  it("单条重新生成只更新当前用户自己的建议", async () => {
    saveContractAiReview({ contractId: 1, actor: actor(1, "张三"), revisionNo: 1, editToken: "token-current", result: result("服务期限未填写") });
    const changed = updateContractAiReviewSuggestion({
      contractId: 1, userId: 1,
      focus: { annotationId: annotationId("________", "服务期限未填写"), clauseKey: "serviceTerm", clauseText: "服务期限为 ________ 止。", quote: "________", occurrence: 0, advice: "服务期限未填写", severity: "must-fix" },
      suggestion: "自双方签署之日起算",
    });
    expect(changed).toBe(true);
    const feed = await loadContractAiReviewFeed(actor(1, "张三"), 1);
    expect(feed.annotations[0].suggestion).toBe("自双方签署之日起算");
  });

  it("无合同读权限时读取 feed 被拒绝", async () => {
    getQuoteContract.mockRejectedValueOnce(Object.assign(new Error("合同不存在"), { code: "NOT_FOUND" }));
    await expect(loadContractAiReviewFeed(actor(2, "李四"), 1)).rejects.toThrow("合同不存在");
  });
});

function informationAnnotation() {
  return ContractReviewAnnotationSchema.parse({
    id: "b", clauseKey: "payment", severity: "suggest", quote: "", occurrence: 0, advice: "付款节点缺失", suggestion: "",
  });
}
