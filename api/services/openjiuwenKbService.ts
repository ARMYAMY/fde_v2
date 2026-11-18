/**
 * openJiuwen 知识库读取召回（层②）：被动召回 + 主动问答。
 *
 * 链路（接入方案建议书形态 A）：query → 商汤 /v1/embeddings（1024 维）→ 自建向量表余弦
 * → 商汤 /v1/rerank 重排 → top-k 拼上下文 → 商汤 chat 生成，答案带引用溯源。
 *
 * 降级链（任一环节失败都不把错误抛给用户）：
 * - 向量不可用 → 关键词兜底检索（只在脱敏正文里匹配）；
 * - 重排不可用 → 保留余弦顺序；
 * - 生成不可用 → 只回检索到的原文要点，标注「仅检索」。
 *
 * 出域边界：上下文里客户名用稳定别名、单号与联系方式全部隐去；精确金额从不存在，
 * 只有金额档。真实客户名/单号只出现在返回给前端的引用卡片（内部界面）。
 */
import { getSqliteClient } from "../queries/connection";
import { chatText, LlmError } from "../lib/llm";
import { cosineSimilarity, embedQuery, rerankDocuments, RetrievalError } from "../integrations/sensetimeRetrieval";
import { keywordSearchChunks, listChunks, listCustomerDocs, type ChunkRow, type DocRow } from "./openjiuwenKbStore";
import { customerAliasOf, scrubForContext } from "./openjiuwenKbSanitizer";

const MAX_CANDIDATES = 12;
const TOP_K = 5;
const RECALL_CACHE_MS = 5 * 60_000;
const RECALL_CACHE_MAX = 64;

export type KbCitation = {
  docKey: string;
  sourceType: string;
  quoteId: number | null;
  contractId: number | null;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  /** 内部界面展示用（出域上下文里是别名）。 */
  customerName: string | null;
  customerAlias: string;
  status: string;
  amountBandLabel: string;
  occurredAtMs: number;
  snippet: string;
  score: number;
};

export type PriceProfile = {
  sampleCount: number;
  acceptedCount: number;
  rejectedCount: number;
  bandLabels: string[];
  minBandCents: number;
  maxBandCents: number;
  label: string;
};

export type RecallResult = {
  quoteId: number;
  customerName: string;
  /** 该客户历史报价/合同（被动召回）。 */
  history: KbCitation[];
  /** 相似配置的历史报价（向量召回 + 重排）。 */
  similar: KbCitation[];
  priceProfile: PriceProfile | null;
  /** 降级说明（前端以弱提示呈现，不报错）。 */
  degraded?: "embedding" | "rerank" | "empty";
  latencyMs: number;
};

export type AskResult = {
  answer: string | null;
  citations: KbCitation[];
  /** kb = 模型基于知识库作答；retrieval = 仅检索要点（模型不可用）。 */
  source: "kb" | "retrieval";
  degraded?: "embedding" | "rerank" | "llm" | "empty";
  latencyMs: number;
};

type QuoteScope = {
  quoteId: number | null;
  customerGroupId: number | null;
  customerAlias: string | null;
  customerName: string | null;
  title: string | null;
};

function loadQuoteScope(quoteId: number): QuoteScope | null {
  const row = getSqliteClient()
    .prepare(
      "SELECT id, title, customer_name AS customerName, customer_group_id AS customerGroupId FROM quotes WHERE id = ?"
    )
    .get(quoteId) as { id: number; title: string; customerName: string; customerGroupId: number | null } | undefined;
  if (!row) return null;
  return {
    quoteId: row.id,
    customerGroupId: row.customerGroupId,
    customerAlias: row.customerGroupId == null ? customerAliasOf(row.customerName) : null,
    customerName: row.customerName,
    title: row.title,
  };
}

function scopedChunks(scope: QuoteScope, excludeQuoteId: number | null = null): ChunkRow[] {
  const byCustomer = scope.customerGroupId != null || scope.customerAlias != null;
  return listChunks({
    customerGroupId: byCustomer ? scope.customerGroupId : null,
    customerNameAlias: byCustomer ? scope.customerAlias : null,
    excludeQuoteId,
  });
}

/** 引用卡片只展示可读片段：去掉行首 Markdown 标题符号，再压平空白。 */
function snippetOf(text: string): string {
  return text
    .split("\n")
    .map(line => line.replace(/^#{1,6}\s+/, "").trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function toCitation(chunk: ChunkRow, score: number, doc: DocRow | null): KbCitation {
  return {
    docKey: chunk.docKey,
    sourceType: chunk.sourceType,
    quoteId: chunk.quoteId,
    contractId: chunk.contractId,
    quoteNo: doc?.quoteNo ?? null,
    contractNo: doc?.contractNo ?? null,
    title: doc?.title ?? chunk.text.split("\n")[0]?.replace(/^#\s*/, "") ?? "",
    customerName: doc?.customerName ?? null,
    customerAlias: chunk.customerAlias,
    status: chunk.status,
    amountBandLabel: chunk.amountBandLabel,
    occurredAtMs: chunk.occurredAtMs,
    snippet: snippetOf(chunk.text),
    score,
  };
}

function docMap(): Map<string, DocRow> {
  const rows = getSqliteClient().prepare("SELECT doc_key AS docKey, quote_no AS quoteNo, contract_no AS contractNo, title, customer_name AS customerName FROM openjiuwen_kb_docs").all() as Array<
    Pick<DocRow, "docKey" | "quoteNo" | "contractNo" | "title" | "customerName">
  >;
  return new Map(rows.map(row => [row.docKey, row as DocRow]));
}

function keywordsOf(text: string): string[] {
  const segments = text
    .split(/[\s，。、？！：；（）()《》,.!?:;'"“”]+/)
    .map(token => token.trim())
    .filter(token => token.length >= 2);
  const tokens = new Set<string>();
  // 先整段，再中文三元/二元组：让「智能客服平台年费报价」也能兜底命中「知识库报价」。
  for (const segment of segments) tokens.add(segment);
  for (const segment of segments) {
    for (let index = 0; index + 3 <= segment.length; index++) tokens.add(segment.slice(index, index + 3));
  }
  for (const segment of segments) {
    for (let index = 0; index + 2 <= segment.length; index++) tokens.add(segment.slice(index, index + 2));
  }
  return [...tokens].slice(0, 8);
}

/** 向量召回 + 重排；失败时逐级降级，永不把上游错误抛给界面。 */
async function searchKnowledge(
  query: string,
  scope: QuoteScope,
  opts: { userId: number; excludeQuoteId?: number | null; excludeDocKeys?: string[] }
): Promise<{ citations: KbCitation[]; degraded?: AskResult["degraded"] }> {
  const docs = docMap();
  const pool = scopedChunks(scope, opts.excludeQuoteId ?? null);
  if (!pool.length) return { citations: [], degraded: "empty" };

  let candidates: Array<{ chunk: ChunkRow; score: number }> = [];
  let degraded: AskResult["degraded"];
  try {
    const embedded = await embedQuery(query, { userId: opts.userId });
    candidates = pool
      .map(chunk => ({ chunk, score: cosineSimilarity(embedded.vector, chunk.embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CANDIDATES);
  } catch (error) {
    if (!(error instanceof RetrievalError)) throw error;
    degraded = "embedding";
    const byCustomer = scope.customerGroupId != null || scope.customerAlias != null;
    candidates = keywordSearchChunks(keywordsOf(query), {
      customerGroupId: byCustomer ? scope.customerGroupId : null,
      excludeQuoteId: opts.excludeQuoteId ?? null,
      limit: MAX_CANDIDATES,
    }).map(chunk => ({ chunk, score: 0.5 }));
    if (!candidates.length) return { citations: [], degraded };
  }

  if (candidates.length > 1) {
    try {
      const reranked = await rerankDocuments(
        query,
        candidates.map(item => item.chunk.text),
        { userId: opts.userId, topN: TOP_K }
      );
      candidates = reranked
        .map(item => ({ chunk: candidates[item.index]!.chunk, score: item.score }))
        .slice(0, TOP_K);
    } catch (error) {
      if (!(error instanceof RetrievalError)) throw error;
      degraded = degraded ?? "rerank";
    }
  }

  const seen = new Set(opts.excludeDocKeys ?? []);
  const citations: KbCitation[] = [];
  for (const item of candidates) {
    if (seen.has(item.chunk.docKey)) continue;
    seen.add(item.chunk.docKey);
    citations.push(toCitation(item.chunk, item.score, docs.get(item.chunk.docKey) ?? null));
    if (citations.length >= TOP_K) break;
  }
  return { citations, degraded };
}

function priceProfileOf(history: KbCitation[]): PriceProfile | null {
  const quotes = history.filter(item => item.sourceType === "quote_revision");
  if (!quotes.length) return null;
  let accepted = 0;
  let rejected = 0;
  for (const item of quotes) {
    if (item.status === "accepted" || item.status === "archived") accepted++;
    if (item.status === "rejected" || item.status === "expired") rejected++;
  }
  // 金额档边界从 doc 元数据补齐（引用卡片只带 label）。
  const rows = getSqliteClient()
    .prepare(
      `SELECT amount_band_label AS label, MIN(amount_band_min_cents) AS minCents, MAX(amount_band_max_cents) AS maxCents, COUNT(*) AS c
         FROM openjiuwen_kb_docs WHERE source_type = 'quote_revision' AND doc_key IN (${quotes.map(() => "?").join(",")})
        GROUP BY amount_band_label`
    )
    .all(...quotes.map(item => item.docKey)) as Array<{ label: string; minCents: number; maxCents: number; c: number }>;
  if (!rows.length) return null;
  const minBandCents = Math.min(...rows.map(item => item.minCents));
  const maxBandCents = Math.max(...rows.map(item => item.maxCents));
  const labels = rows.map(item => item.label);
  const mostCommon = [...rows].sort((a, b) => b.c - a.c)[0]?.label ?? "";
  return {
    sampleCount: quotes.length,
    acceptedCount: accepted,
    rejectedCount: rejected,
    bandLabels: labels,
    minBandCents,
    maxBandCents,
    label: labels.length > 1 ? `${mostCommon} 为主（共 ${labels.length} 个价位带）` : mostCommon,
  };
}

const recallCache = new Map<number, { at: number; value: RecallResult }>();

function cacheSet(quoteId: number, value: RecallResult) {
  if (recallCache.size >= RECALL_CACHE_MAX) {
    const oldest = [...recallCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) recallCache.delete(oldest[0]);
  }
  recallCache.set(quoteId, { at: Date.now(), value });
}

/** 进入报价/合同页时的被动召回：该客户历史 + 相似配置报价区间。 */
export async function recallForQuote(input: {
  quoteId: number;
  userId: number;
  /** 测试/管理用：绕过缓存。 */
  fresh?: boolean;
}): Promise<RecallResult | null> {
  const scope = loadQuoteScope(input.quoteId);
  if (!scope) return null;
  const cached = recallCache.get(input.quoteId);
  if (!input.fresh && cached && Date.now() - cached.at < RECALL_CACHE_MS) return cached.value;

  const started = Date.now();
  const alias = scope.customerAlias ?? customerAliasOf(scope.customerName);
  const docs = docMap();
  const historyDocs = listCustomerDocs({
    customerGroupId: scope.customerGroupId,
    customerAlias: scope.customerGroupId == null ? alias : null,
    excludeQuoteId: input.quoteId,
    limit: 12,
  });
  const history: KbCitation[] = historyDocs.map(doc => ({
    docKey: doc.docKey,
    sourceType: doc.sourceType,
    quoteId: doc.quoteId,
    contractId: doc.contractId,
    quoteNo: doc.quoteNo,
    contractNo: doc.contractNo,
    title: doc.title,
    customerName: doc.customerName,
    customerAlias: doc.customerAlias,
    status: doc.status,
    amountBandLabel: doc.amountBandLabel,
    occurredAtMs: doc.occurredAtMs,
    snippet: snippetOf(doc.body.split("\n").filter(Boolean).slice(1, 3).join("\n")),
    score: 1,
  }));

  const query = (scope.title ?? "").trim() || "历史报价";
  // 相近配置跨客户检索（团队内报价对全员可见），但排除当前这一单与该客户历史（上面已单独展示）。
  const similarSearch = await searchKnowledge(
    query,
    { quoteId: null, customerGroupId: null, customerAlias: null, customerName: null, title: query },
    { userId: input.userId, excludeQuoteId: input.quoteId, excludeDocKeys: history.map(item => item.docKey) }
  );
  const similar = similarSearch.citations.map(citation => ({
    ...citation,
    title: docs.get(citation.docKey)?.title ?? citation.title,
  }));

  const result: RecallResult = {
    quoteId: input.quoteId,
    customerName: scope.customerName ?? "",
    history,
    similar,
    priceProfile: priceProfileOf(history),
    ...(similarSearch.degraded ? { degraded: similarSearch.degraded as RecallResult["degraded"] } : {}),
    latencyMs: Date.now() - started,
  };
  cacheSet(input.quoteId, result);
  return result;
}

/** 主动问答：检索 → 重排 → 生成，答案附引用编号。 */
export async function askKnowledge(input: {
  question: string;
  quoteId?: number | null;
  contractId?: number | null;
  userId: number;
  operationTimeoutMs?: number;
}): Promise<AskResult> {
  const started = Date.now();
  const question = input.question.trim().slice(0, 500);
  if (!question) throw new Error("问题不能为空");

  let scope: QuoteScope = { quoteId: null, customerGroupId: null, customerAlias: null, customerName: null, title: null };
  if (input.quoteId) {
    scope = loadQuoteScope(input.quoteId) ?? scope;
  } else if (input.contractId) {
    const contract = getSqliteClient()
      .prepare("SELECT quote_id AS quoteId FROM quote_contracts WHERE id = ?")
      .get(input.contractId) as { quoteId: number } | undefined;
    if (contract) scope = loadQuoteScope(contract.quoteId) ?? scope;
  }

  let search = await searchKnowledge(question, scope, { userId: input.userId });
  // 该客户知识库为空时回落到全团队（「类似项目一般报多少」这类问题不该被客户范围挡住）。
  if (!search.citations.length && (scope.customerGroupId != null || scope.customerAlias != null)) {
    search = await searchKnowledge(
      question,
      { quoteId: null, customerGroupId: null, customerAlias: null, customerName: null, title: scope.title },
      { userId: input.userId, excludeQuoteId: scope.quoteId }
    );
  }
  if (!search.citations.length) {
    return {
      answer: "知识库里还没有可引用的报价或合同记录。等同步任务跑过一轮（或到 AI 中台点「立即同步」）后再问。",
      citations: [],
      source: "retrieval",
      degraded: search.degraded ?? "empty",
      latencyMs: Date.now() - started,
    };
  }

  const context = search.citations
    .map((citation, index) => {
      const body = citation.snippet;
      const alias = citation.customerAlias;
      return `[${index + 1}] ${scrubForContext(body, alias, citation.customerName)}\n（来源：${citation.sourceType === "quote_contract" ? "合同" : "报价"}，状态 ${citation.status}，金额档 ${citation.amountBandLabel}）`;
    })
    .join("\n\n");

  const messages = [
    {
      role: "system" as const,
      content: [
        "你是 FDE 团队的报价与合同知识库助手。只依据下面给出的历史资料回答，不要编造资料里没有的数字或客户名。",
        "资料已脱敏：客户名是别名，金额只有区间（例如 30–60 万），回答里不要给出精确金额，也不要去推测毛利、成本或内部红线。",
        "回答用中文短句：先给结论，再给依据；引用资料时用 [编号] 标注来源（例如 [1]）。",
        "资料不足以回答时直接说「知识库里没有这类记录」，并说明还需要什么信息。",
      ].join("\n"),
    },
    {
      role: "user" as const,
      content: `历史资料：\n${context}\n\n问题：${question}`,
    },
  ];

  try {
    const answer = await chatText(messages, {
      temperature: 0.2,
      maxTokens: 800,
      operationTimeoutMs: input.operationTimeoutMs ?? 90_000,
    });
    return {
      answer: answer.trim(),
      citations: search.citations,
      source: "kb",
      ...(search.degraded ? { degraded: search.degraded } : {}),
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    // 模型不可用 → 只回检索要点，界面标注「仅检索」，不暴露上游错误。
    if (!(error instanceof LlmError)) throw error;
    const bullets = search.citations
      .map((citation, index) => `[${index + 1}] ${citation.title}（${citation.status}，${citation.amountBandLabel}）`)
      .join("\n");
    return {
      answer: `AI 解读暂时不可用，先给你检索到的记录要点：\n${bullets}`,
      citations: search.citations,
      source: "retrieval",
      degraded: "llm",
      latencyMs: Date.now() - started,
    };
  }
}

/** 仅检索（「查看原始片段」用）：不调模型，只回召回结果。 */
export async function searchOnly(input: { query: string; quoteId?: number | null; userId: number }) {
  const scope = input.quoteId ? loadQuoteScope(input.quoteId) : null;
  const search = await searchKnowledge(input.query, scope ?? { quoteId: null, customerGroupId: null, customerAlias: null, customerName: null, title: null }, {
    userId: input.userId,
  });
  return search;
}

export function clearRecallCache(): void {
  recallCache.clear();
}
