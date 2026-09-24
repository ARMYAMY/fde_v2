/** 管理/验收 CLI：重建知识索引，并执行不输出正文的检索烟测。 */
import { getSqliteClient } from "../api/queries/connection";
import {
  getKnowledgeIndexStatus,
  rebuildKnowledgeIndex,
  searchKnowledge,
} from "../api/services/knowledgeIndex";
import { runStructuredQuery } from "../api/services/knowledgeQuery";

const rebuilt = rebuildKnowledgeIndex();
const smokeQueries = ["客户需求", "数据安全顾虑", "预算方案"];
const smoke = smokeQueries.map((query) => ({
  query,
  hits: searchKnowledge(query, { limit: 5 }).length,
}));
const structuredSmoke = [
  { intent: "overdue_tasks" as const, query: "哪些任务逾期了" },
  { intent: "stalled_customers" as const, query: "哪些客户还在试用阶段且超过30天没推进" },
  { intent: "stage_customers" as const, query: "哪些客户在试用阶段" },
  { intent: "overview" as const, query: "当前业务概况" },
].map(({ intent, query }) => ({
  intent,
  rows: runStructuredQuery(intent, query).rows.length,
}));
const quickCheck = getSqliteClient().pragma("quick_check", { simple: true });
if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);

console.log(JSON.stringify({
  rebuiltChunks: rebuilt.count,
  status: getKnowledgeIndexStatus(),
  smoke,
  structuredSmoke,
  quickCheck,
}));
