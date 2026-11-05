import { z } from "zod";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { chatText } from "../lib/llm";
import {
  getKnowledgeIndexStatus,
  rebuildKnowledgeIndex,
  searchKnowledge,
  type KnowledgeSource,
} from "../services/knowledgeIndex";
import { routeKnowledgeQuery } from "../services/knowledgePolicy";
import { runStructuredQuery, type StructuredQueryResult } from "../services/knowledgeQuery";
import { acquireKnowledgeRequest } from "../services/knowledgeRequestLimits";
import { measureKnowledgeRetrieval } from "../services/knowledgeTelemetry";

function buildEvidencePack(sources: KnowledgeSource[]): string {
  return sources
    .map(
      (source, index) =>
        `[S${index + 1}] ${source.title}\n客户：${source.customerName ?? "全局"}\n类型：${source.sourceType}\n原文：${source.excerpt}`,
    )
    .join("\n\n");
}

function fallbackAnswer(
  routeType: "sql" | "rag" | "hybrid",
  sources: KnowledgeSource[],
  structured: StructuredQueryResult | null,
): string {
  if (!sources.length) return "基于当前已入库的数据，暂时无法确认这个问题。可以补充客户资料或换一个更具体的问法。";
  const heading = structured?.description ?? `检索到 ${sources.length} 条相关资料。`;
  const details = sources
    .slice(0, 8)
    .map((source, index) => `${index + 1}. ${source.title}：${source.excerpt}`)
    .join("\n");
  return `${heading}\n\n${details}\n\n（AI 总结暂不可用，以上为系统直接返回的原始证据；查询通道：${routeType}。）`;
}

export const knowledgeBaseRouter = createRouter({
  ask: protectedQuery
    .input(z.object({ query: z.string().trim().min(2).max(500) }))
    .mutation(async ({ input, ctx }) => {
      const release = acquireKnowledgeRequest(ctx.user.id);
      try {
        const policy = routeKnowledgeQuery(input.query);
        const { structured, sources } = measureKnowledgeRetrieval(policy.routeType, () => {
          const structured = policy.intent ? runStructuredQuery(policy.intent, input.query, ctx.user) : null;
          let sources: KnowledgeSource[];

          if (policy.routeType === "sql") {
            sources = structured?.sources ?? [];
          } else if (policy.routeType === "hybrid") {
            const retrieved = searchKnowledge(input.query, ctx.user, {
              customerGroupIds: structured?.customerGroupIds,
              limit: 12,
            });
            const seen = new Set<string>();
            sources = [...(structured?.sources ?? []), ...retrieved].filter((source) => {
              const key = `${source.sourceType}:${source.sourceId}:${source.excerpt}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            }).slice(0, 16);
          } else {
            sources = searchKnowledge(input.query, ctx.user, { limit: 12 });
          }

          return { structured, sources };
        });

        if (!sources.length) {
          return {
            answer: fallbackAnswer(policy.routeType, sources, structured),
            sources,
            routeType: policy.routeType,
            degraded: false,
            structuredSummary: structured?.description ?? null,
          };
        }

        const structuredData = structured
          ? JSON.stringify({ description: structured.description, rows: structured.rows }, null, 2)
          : "无；本次仅使用知识片段检索。";
        const evidencePack = buildEvidencePack(sources);
        try {
          const answer = await chatText(
            [
              {
                role: "system",
                content: `你是 FDE 工作台的可信知识助手。你只能依据用户消息中提供的数据库结果和证据片段回答，不得使用外部知识补全事实。\n\n规则：\n1. 先直接回答，再列出关键依据。\n2. 每个事实结论必须标注对应来源编号，如 [S1]。\n3. 数字、预算、报价必须按资料原样表达，不得改写数值。\n4. 资料不足时明确写“基于现有数据无法确认”，不得猜测。\n5. 不得声称你查看了未提供的文件或系统。\n6. 使用简洁中文；不要输出来源编号之外的虚构链接。`,
              },
              {
                role: "user",
                content: `用户问题：${input.query}\n\n查询通道：${policy.routeType}\n\n数据库结构化结果：\n${structuredData}\n\n证据片段：\n${evidencePack}`,
              },
            ],
            { temperature: 0.1, maxTokens: 1800 },
          );
          return {
            answer,
            sources,
            routeType: policy.routeType,
            degraded: false,
            structuredSummary: structured?.description ?? null,
          };
        } catch {
          return {
            answer: fallbackAnswer(policy.routeType, sources, structured),
            sources,
            routeType: policy.routeType,
            degraded: true,
            structuredSummary: structured?.description ?? null,
          };
        }
      } finally {
        release();
      }
    }),

  rebuild: adminQuery.mutation(() => {
    const result = rebuildKnowledgeIndex();
    return { success: true, count: result.count };
  }),

  status: protectedQuery.query(() => getKnowledgeIndexStatus()),
});
