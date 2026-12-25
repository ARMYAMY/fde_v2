import { z } from "zod";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { chatText } from "../lib/llm";
import {
  getKnowledgeIndexStatus,
  KnowledgeIndexUnavailableError,
  rebuildKnowledgeIndex,
  searchKnowledge,
  type KnowledgeIndexStatus,
  type KnowledgeSearchOptions,
  type KnowledgeSource,
} from "../services/knowledgeIndex";
import {
  describeKnowledgeSourceTypes,
  detectKnowledgeSourceTypes,
  routeKnowledgeQuery,
  type KnowledgeSourceType,
} from "../services/knowledgePolicy";
import {
  detectUnmatchedCustomerMention,
  resolveKnowledgeCustomerScope,
  type KnowledgeCustomerScope,
} from "../services/knowledgeCustomerScope";
import { runStructuredQuery, type StructuredQueryResult } from "../services/knowledgeQuery";
import { createContactPrivacyProjection } from "../application/customer/contactPrivacyProjection";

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
    .map((source, index) => `${index + 1}. ${source.customerName ? `[${source.customerName}] ` : ""}${source.title}：${source.excerpt}`)
    .join("\n");
  return `${heading}\n\n${details}\n\n（AI 总结暂不可用，以上为系统直接返回的原始证据；查询通道：${routeType}。）`;
}

function noDataAnswer(
  scope: KnowledgeCustomerScope | null,
  unmatchedMention: string | null,
  sourceTypes: KnowledgeSourceType[],
): string | null {
  if (!scope && !unmatchedMention) return null;
  const typeLabel = sourceTypes.length ? `${describeKnowledgeSourceTypes(sourceTypes)}类` : "相关";
  if (!scope && unmatchedMention) {
    return `未找到与“${unmatchedMention}”匹配的客户，该客户暂无此类数据。为避免返回到其他客户，本次未执行全局检索；请先确认客户名称，或在客户资料中补充后再提问。`;
  }
  return `${scope!.customerName} 目前没有${typeLabel}数据。该客户暂无此类数据；本次只检索该客户范围，没有退回到其他客户的全局结果。`;
}

function indexUnavailableAnswer(error: unknown): string {
  const hint =
    error instanceof KnowledgeIndexUnavailableError
      ? error.hint
      : `知识检索暂不可用：${error instanceof Error ? error.message : String(error)}。请运行 node dist/migrate-knowledge.js 初始化索引，或由管理员重建索引。`;
  return `${hint}\n\n当前未返回任何客户资料，也不会自动调用 AI 模型。`;
}

function unavailableStatus(hint: string): KnowledgeIndexStatus {
  return {
    ready: false,
    totalChunks: 0,
    sourceChunks: 0,
    pendingSync: null,
    lastRebuildAt: null,
    fts5: false,
    hint,
  };
}

function searchOptionsFor(
  scope: KnowledgeCustomerScope | null,
  sourceTypes: KnowledgeSourceType[],
  structuredGroupIds: number[] | undefined,
  limit: number,
): KnowledgeSearchOptions {
  return {
    customerIds: scope?.customerId == null ? undefined : [scope.customerId],
    customerGroupIds:
      scope?.customerGroupId != null ? [scope.customerGroupId] : structuredGroupIds,
    sourceTypes: sourceTypes.length ? sourceTypes : undefined,
    limit,
  };
}

export const knowledgeBaseRouter = createRouter({
  ask: protectedQuery
    .input(z.object({ query: z.string().trim().min(2).max(500) }))
    .mutation(async ({ input }) => {
      const policy = routeKnowledgeQuery(input.query);
      const sourceTypes = detectKnowledgeSourceTypes(input.query);
      const customerScope = resolveKnowledgeCustomerScope(input.query);
      const unmatchedMention = customerScope ? null : detectUnmatchedCustomerMention(input.query);
      if (unmatchedMention) {
        const answer = noDataAnswer(null, unmatchedMention, sourceTypes)!;
        return {
          answer,
          sources: [] as KnowledgeSource[],
          routeType: policy.routeType,
          degraded: false,
          structuredSummary: null,
          hint: null,
        };
      }
      let structured = policy.intent
        ? runStructuredQuery(policy.intent, input.query, customerScope)
        : null;
      let sources: KnowledgeSource[];

      try {
        if (policy.routeType === "sql") {
          sources = structured?.sources ?? [];
        } else if (policy.routeType === "hybrid") {
          const retrieved = searchKnowledge(
            input.query,
            searchOptionsFor(customerScope, sourceTypes, structured?.customerGroupIds, 12),
          );
          const seen = new Set<string>();
          sources = [...(structured?.sources ?? []), ...retrieved].filter((source) => {
            const key = `${source.sourceType}:${source.sourceId}:${source.excerpt}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }).slice(0, 16);
        } else {
          sources = searchKnowledge(
            input.query,
            searchOptionsFor(customerScope, sourceTypes, undefined, 12),
          );
        }
      } catch (error) {
        const answer = indexUnavailableAnswer(error);
        return {
          answer,
          sources: [] as KnowledgeSource[],
          routeType: policy.routeType,
          degraded: true,
          structuredSummary: null,
          hint: answer,
        };
      }

      const privacy = createContactPrivacyProjection();
      sources = sources.map(source => source.customerGroupId != null
        ? privacy.forGroup(source.customerGroupId, source)
        : source.customerId != null ? privacy.forVisit(source.customerId, source) : source);
      if (structured) structured = {
        ...structured,
        rows: structured.rows.map(row => typeof row.customer_group_id === "number"
          ? privacy.forGroup(row.customer_group_id, row)
          : typeof row.customer_id === "number" ? privacy.forVisit(row.customer_id, row) : row),
        sources,
      };
      // Re-read settings after an awaited model call: an in-flight answer must
      // not reveal a name after the owner has enabled anonymity.
      const publicResult = <T extends { answer: string; sources: KnowledgeSource[]; structuredSummary: string | null; hint: string | null }>(value: T): T => {
        const current = createContactPrivacyProjection();
        let text = { answer: value.answer, structuredSummary: value.structuredSummary, hint: value.hint };
        for (const groupId of new Set(sources.flatMap(source => source.customerGroupId != null ? [source.customerGroupId] : []))) {
          text = current.forGroup(groupId, text);
        }
        for (const visitId of new Set(sources.flatMap(source => source.customerGroupId == null && source.customerId != null ? [source.customerId] : []))) {
          text = current.forVisit(visitId, text);
        }
        return { ...value, ...text, sources: value.sources.map(source => source.customerGroupId != null
          ? current.forGroup(source.customerGroupId, source)
          : source.customerId != null ? current.forVisit(source.customerId, source) : source) };
      };

      if (
        customerScope &&
        sourceTypes.length &&
        !sources.some((source) => sourceTypes.includes(source.sourceType as KnowledgeSourceType))
      ) {
        const answer = noDataAnswer(customerScope, null, sourceTypes)!;
        return publicResult({
          answer,
          sources: [],
          routeType: policy.routeType,
          degraded: false,
          structuredSummary: null,
          hint: null,
        });
      }

      if (!sources.length) {
        const scopedNoData = noDataAnswer(customerScope, unmatchedMention, sourceTypes);
        return publicResult({
          answer: scopedNoData ?? fallbackAnswer(policy.routeType, sources, structured),
          sources,
          routeType: policy.routeType,
          degraded: false,
          structuredSummary: structured?.description ?? null,
          hint: scopedNoData ? scopedNoData : null,
        });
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
              content: `用户问题：${input.query}\n\n查询通道：${policy.routeType}${customerScope ? `\n客户范围：${customerScope.customerName}（只允许引用该客户资料）` : ""}\n\n数据库结构化结果：\n${structuredData}\n\n证据片段：\n${evidencePack}`,
            },
          ],
          { temperature: 0.1, maxTokens: 1800 },
        );
        return publicResult({
          answer,
          sources,
          routeType: policy.routeType,
          degraded: false,
          structuredSummary: structured?.description ?? null,
          hint: null,
        });
      } catch {
        return publicResult({
          answer: fallbackAnswer(policy.routeType, sources, structured),
          sources,
          routeType: policy.routeType,
          degraded: true,
          structuredSummary: structured?.description ?? null,
          hint: null,
        });
      }
    }),

  rebuild: adminQuery.mutation(() => {
    try {
      const result = rebuildKnowledgeIndex();
      return { success: true, count: result.count, hint: null };
    } catch (error) {
      const hint = indexUnavailableAnswer(error);
      return { success: false, count: 0, hint };
    }
  }),

  status: protectedQuery.query(() => {
    try {
      return getKnowledgeIndexStatus();
    } catch (error) {
      return unavailableStatus(indexUnavailableAnswer(error));
    }
  }),
});
