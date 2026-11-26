import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resolveAiConfig = vi.hoisted(() => vi.fn());
const resolveAiChain = vi.hoisted(() => vi.fn());
vi.mock("../services/aiServiceConfig", () => ({ resolveAiConfig, resolveAiChain }));

import { cosineSimilarity, embedTexts, embedQuery, rerankDocuments, RetrievalError } from "./sensetimeRetrieval";

const VECTOR_A = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
const VECTOR_B = [0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1];

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  resolveAiConfig.mockReset();
  resolveAiConfig.mockReturnValue({
    apiKey: "sk-test-key",
    baseUrl: "https://token.example.invalid/api",
    model: "qwen3.8-27b",
    audioModel: "seed-asr-2.0",
    thinkingEnabled: true,
    version: 3,
  });
  globalThis.fetch = vi.fn();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("商汤向量 / 重排调用", () => {
  it("批量向量化：空文本占位 null、请求体带模型与批量输入、凭据走 Bearer", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ data: [{ embedding: VECTOR_A }, { embedding: VECTOR_B }] });
    }) as never;

    const result = await embedTexts(["第一段", "", "第三段"], { userId: 5 });
    expect(result.model).toBe("qwen3.7-text-embedding");
    expect(result.dim).toBe(8);
    expect(result.vectors[0]).toEqual(VECTOR_A);
    expect(result.vectors[1]).toBeNull();
    expect(result.vectors[2]).toEqual(VECTOR_B);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://token.example.invalid/api/v1/embeddings");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-test-key");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ model: "qwen3.7-text-embedding", input: ["第一段", "第三段"] });
  });

  it("单文本查询向量化，空向量视为失败", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ data: [{ embedding: VECTOR_A }] })) as never;
    const result = await embedQuery("历史报价");
    expect(result.vector).toEqual(VECTOR_A);

    globalThis.fetch = vi.fn(async () => jsonResponse({ data: [{ embedding: [] }] })) as never;
    await expect(embedQuery("历史报价")).rejects.toBeInstanceOf(RetrievalError);
  });

  it("重排按 relevance_score 降序返回，单文档不发起请求", async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(init);
      return jsonResponse({
        results: [
          { index: 0, relevance_score: 0.2 },
          { index: 2, relevance_score: 0.9 },
          { index: 1, relevance_score: 0.5 },
        ],
      });
    }) as never;
    const items = await rerankDocuments("客户偏好", ["a", "b", "c"], { topN: 2 });
    expect(items[0]).toEqual({ index: 2, score: 0.9 });
    expect(items[1]).toEqual({ index: 1, score: 0.5 });
    const body = JSON.parse(String(calls[0]!.body));
    // 实测口径：网关只接受 documents，传 docs 会 400（2026-11-18 实测）。
    expect(body).toMatchObject({ model: "qwen3.7-text-rerank", query: "客户偏好", documents: ["a", "b", "c"], top_n: 2 });
    expect(body.docs).toBeUndefined();

    expect(await rerankDocuments("单文档", ["only"])).toEqual([{ index: 0, score: 1 }]);
    expect(calls).toHaveLength(1);
  });

  it("上游 5xx / 格式异常包成 RetrievalError（调用方据此降级）", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: "boom" }, 503)) as never;
    await expect(embedTexts(["x"])).rejects.toBeInstanceOf(RetrievalError);

    globalThis.fetch = vi.fn(async () => jsonResponse({ data: [{ embedding: [1, 2] }] })) as never;
    const error = await embedTexts(["x"]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetrievalError);
    expect((error as RetrievalError).kind).toBe("invalid");
  });

  it("未配置 AI 服务时直接配置错误，不发请求", async () => {
    resolveAiConfig.mockImplementation(() => {
      throw new Error("AI服务尚未配置，请联系管理员");
    });
    const error = await embedTexts(["x"]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetrievalError);
    expect((error as RetrievalError).kind).toBe("config");
  });

  it("余弦相似度：同向 1、正交 0、零向量 0", () => {
    expect(cosineSimilarity([1, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0, 0, 0, 0, 0, 0, 0], [0, 1, 0, 0, 0, 0, 0, 0])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0, 0, 0, 0, 0, 0, 0], VECTOR_A)).toBe(0);
  });
});
