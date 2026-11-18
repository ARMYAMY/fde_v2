/**
 * 商汤 token.sensetime.com 的向量与重排调用（openJiuwen 知识库检索底座）。
 *
 * 实测口径（openjiuwen端点探测.md §3.1 / 证据 04、06）：
 * - `POST {baseUrl}/v1/embeddings` { model: qwen3.7-text-embedding, input } → 1024 维
 * - `POST {baseUrl}/v1/rerank` { model: qwen3.7-text-rerank, query, documents, top_n }
 *   → `results[].index + relevance_score`
 *   注意：实测（2026-11-18）该网关只接受 `documents`；传 `docs` 返回
 *   400 `参数错误：body`（探测报告里的 `docs` 口径已失效，以本次实测为准）。
 *
 * 凭据不落库、不打印：复用 resolveAiConfig()（DB 加密存储 + 同一解密路径），
 * 与聊天共用 providerCall 的并发租约、超时与审计日志（modelLabel 标注向量模型）。
 */
import { z } from "zod";
import { resolveAiConfig } from "../services/aiServiceConfig";
import { aiTimeout, providerCall, providerJson, type AiSnapshot } from "../services/aiProvider";
import { AiServiceError } from "../services/aiResources";

export const DEFAULT_EMBEDDING_MODEL = "qwen3.7-text-embedding";
export const DEFAULT_RERANK_MODEL = "qwen3.7-text-rerank";

/** 单次批量上限：控制单请求体量与失败重试成本。 */
const MAX_BATCH = 16;
const EMBEDDING_MAX_CHARS = 4_000;

export class RetrievalError extends Error {
  readonly kind: "config" | "provider" | "network" | "invalid";
  readonly status?: number;
  constructor(message: string, kind: RetrievalError["kind"], status?: number) {
    super(message);
    this.name = "RetrievalError";
    this.kind = kind;
    this.status = status;
  }
}

export function embeddingModel(): string {
  return (process.env.OPENJIUWEN_KB_EMBEDDING_MODEL || "").trim() || DEFAULT_EMBEDDING_MODEL;
}
export function rerankModel(): string {
  return (process.env.OPENJIUWEN_KB_RERANK_MODEL || "").trim() || DEFAULT_RERANK_MODEL;
}

function config(): AiSnapshot {
  try {
    return resolveAiConfig();
  } catch (error) {
    throw new RetrievalError(
      error instanceof AiServiceError ? error.message : "AI服务尚未配置",
      "config"
    );
  }
}

const EmbeddingResponseSchema = z.object({
  data: z.array(z.object({ embedding: z.array(z.number()) })),
});
const RerankResponseSchema = z.object({
  results: z.array(z.object({ index: z.number(), relevance_score: z.number() })),
});

function assertVector(vector: number[]): number[] {
  if (!Array.isArray(vector) || vector.length < 8 || vector.length > 8_192) {
    throw new RetrievalError("向量维度异常", "invalid");
  }
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new RetrievalError("向量含非法数值", "invalid");
  }
  return vector;
}

/** 批量向量化；文本超长先截断，空文本跳过（返回 null 占位以保持下标对齐）。 */
export async function embedTexts(
  texts: string[],
  opts: { signal?: AbortSignal; userId?: number } = {}
): Promise<{ vectors: Array<number[] | null>; model: string; dim: number }> {
  if (!texts.length) return { vectors: [], model: embeddingModel(), dim: 0 };
  const model = embeddingModel();
  const prepared = texts.map(text => (text ?? "").trim().slice(0, EMBEDDING_MAX_CHARS));
  const call = providerCall(
    config(),
    "kb_embedding",
    opts.signal,
    aiTimeout("OPENJIUWEN_KB_EMBEDDING_TIMEOUT_MS", 60_000),
    opts.userId,
    model
  );
  let state = "failed";
  try {
    const vectors: Array<number[] | null> = [];
    let dim = 0;
    for (let offset = 0; offset < prepared.length; offset += MAX_BATCH) {
      const batch = prepared.slice(offset, offset + MAX_BATCH);
      const nonEmpty = batch.filter(text => text.length > 0);
      if (!nonEmpty.length) {
        vectors.push(...batch.map(() => null));
        continue;
      }
      const data = await providerJson(
        await call.fetch(
          "/v1/embeddings",
          JSON.stringify({ model, input: nonEmpty, encoding_format: "float" })
        ),
        call.signal
      );
      const parsed = EmbeddingResponseSchema.safeParse(data);
      if (!parsed.success) throw new RetrievalError("向量接口返回格式异常", "invalid");
      const raw = parsed.data.data.map(item => assertVector(item.embedding));
      if (raw.length !== nonEmpty.length) throw new RetrievalError("向量条数与请求不一致", "invalid");
      if (raw[0]) {
        dim = raw[0].length;
        if (raw.some(vector => vector.length !== dim)) throw new RetrievalError("向量维度不一致", "invalid");
      }
      let cursor = 0;
      for (const text of batch) vectors.push(text.length ? (raw[cursor++] ?? null) : null);
    }
    state = "success";
    return { vectors, model, dim };
  } catch (error) {
    if (error instanceof RetrievalError) throw error;
    throw new RetrievalError(
      error instanceof AiServiceError ? error.message : "向量服务调用失败",
      error instanceof AiServiceError && error.code === "network" ? "network" : "provider"
    );
  } finally {
    call.finish(state);
    call.abort();
  }
}

/** 单文本向量化（查询侧）：失败抛 RetrievalError，调用方据此降级。 */
export async function embedQuery(text: string, opts: { signal?: AbortSignal; userId?: number } = {}) {
  const result = await embedTexts([text], opts);
  const vector = result.vectors[0];
  if (!vector) throw new RetrievalError("查询向量为空", "invalid");
  return { vector, model: result.model, dim: result.dim };
}

export type RerankItem = { index: number; score: number };

/** 重排：失败抛 RetrievalError（调用方回落余弦顺序，不向用户报错）。 */
export async function rerankDocuments(
  query: string,
  documents: string[],
  opts: { signal?: AbortSignal; userId?: number; topN?: number } = {}
): Promise<RerankItem[]> {
  if (documents.length < 2) return documents.map((_, index) => ({ index, score: 1 }));
  const model = rerankModel();
  const call = providerCall(
    config(),
    "kb_rerank",
    opts.signal,
    aiTimeout("OPENJIUWEN_KB_RERANK_TIMEOUT_MS", 45_000),
    opts.userId,
    model
  );
  let state = "failed";
  try {
    const data = await providerJson(
      await call.fetch(
        "/v1/rerank",
        JSON.stringify({
          model,
          query: (query ?? "").slice(0, EMBEDDING_MAX_CHARS),
          documents: documents.map(doc => doc.slice(0, EMBEDDING_MAX_CHARS)),
          top_n: Math.min(opts.topN ?? documents.length, documents.length),
        })
      ),
      call.signal
    );
    const parsed = RerankResponseSchema.safeParse(data);
    if (!parsed.success) throw new RetrievalError("重排接口返回格式异常", "invalid");
    const items = parsed.data.results
      .filter(item => Number.isInteger(item.index) && item.index >= 0 && item.index < documents.length)
      .map(item => ({ index: item.index, score: Number.isFinite(item.relevance_score) ? item.relevance_score : 0 }))
      .sort((a, b) => b.score - a.score);
    if (!items.length) throw new RetrievalError("重排结果为空", "invalid");
    state = "success";
    return items;
  } catch (error) {
    if (error instanceof RetrievalError) throw error;
    throw new RetrievalError(
      error instanceof AiServiceError ? error.message : "重排服务调用失败",
      error instanceof AiServiceError && error.code === "network" ? "network" : "provider"
    );
  } finally {
    call.finish(state);
    call.abort();
  }
}

/** 余弦相似度：向量已在写入时缓存模长，查询侧另算。 */
export function cosineSimilarity(a: number[], b: number[], normA?: number, normB?: number): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  for (let index = 0; index < length; index++) dot += a[index]! * b[index]!;
  const na = normA ?? Math.sqrt(a.reduce((sum, value) => sum + value * value, 0));
  const nb = normB ?? Math.sqrt(b.reduce((sum, value) => sum + value * value, 0));
  if (!na || !nb) return 0;
  return dot / (na * nb);
}
