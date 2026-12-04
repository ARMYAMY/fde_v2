/**
 * 知识问答的客户实体识别。
 *
 * 只负责“问题里点名了哪个客户”，不负责权限：权限仍由 protectedQuery 统一控制。
 * 客户别名来自 customers.name / slug / data.customer_profile 与 customer_groups.name；
 * 取问题中最长的唯一匹配，匹配到多个客户时不加过滤，避免跨客户误收口。
 */
import { getSqliteClient } from "../queries/connection";

export type KnowledgeCustomerScope = {
  customerId: number | null;
  customerGroupId: number | null;
  customerName: string;
  matchedAlias: string;
};

type RawRow = Record<string, unknown>;

type CustomerCandidate = {
  alias: string;
  normalizedAlias: string;
  customerId: number | null;
  customerGroupId: number | null;
  customerName: string;
};

const PROFILE_ALIAS_KEYS = [
  "name",
  "display_name",
  "displayName",
  "short_name",
  "shortName",
  "english_name",
  "englishName",
  "alias",
  "aliases",
  "other_names",
  "otherNames",
];

const GENERIC_CUSTOMER_PREFIXES = new Set([
  "该", "这个", "那个", "这些", "那些", "哪些", "哪个", "每个", "各个", "所有", "全部",
  "现有", "已有", "潜在", "目标", "重点", "核心", "重要", "关键", "头部", "标杆",
  "大", "小", "老", "新", "中小", "我的", "我们", "你们", "他们", "她们", "本", "某",
  "公司", "集团", "客户", "服务", "问题", "需求", "业务", "行业", "怎么", "如何", "什么", "为何", "是否",
  "多少", "几个", "一家", "两家", "多家", "这家", "那家", "每家", "企业", "个人",
  "线上", "线下", "国内", "海外", "本地", "区域",
]);

function asText(value: unknown): string {
  if (value == null) return "";
  return typeof value === "string" ? value.trim() : String(value).trim();
}

function asId(value: unknown): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizeAlias(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\s\u3000]+/g, "");
}

/** “演示零售企业 / 零售样例”这类复合名拆成可单独命中的别名。 */
function pushAlias(target: string[], value: unknown) {
  const text = asText(value);
  if (!text) return;
  target.push(text);
  for (const part of text.split(/[/|｜、，,;；]+/)) {
    if (part.trim()) target.push(part.trim());
  }
}

function parseProfileAliases(data: unknown): string[] {
  const text = asText(data);
  if (!text) return [];
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return [];
  }
  const profile = parsed.customer_profile;
  if (!profile || typeof profile !== "object") return [];
  const record = profile as Record<string, unknown>;
  const aliases: string[] = [];
  for (const key of PROFILE_ALIAS_KEYS) {
    const value = record[key];
    if (Array.isArray(value)) {
      for (const item of value) pushAlias(aliases, item);
    } else if (typeof value === "string") {
      pushAlias(aliases, value);
    }
  }
  return aliases;
}

function queryRows(sql: string): RawRow[] {
  try {
    return getSqliteClient().prepare(sql).all() as RawRow[];
  } catch {
    // 全新库尚未建 customers/customer_groups 时不做客户收口，由上层按普通检索处理。
    return [];
  }
}

function buildCandidates(): CustomerCandidate[] {
  const candidates: CustomerCandidate[] = [];

  for (const group of queryRows("SELECT id, name FROM customer_groups")) {
    const groupId = asId(group.id);
    const groupName = asText(group.name);
    if (groupId == null || !groupName) continue;
    for (const alias of [groupName]) {
      candidates.push({
        alias,
        normalizedAlias: normalizeAlias(alias),
        customerId: null,
        customerGroupId: groupId,
        customerName: groupName,
      });
    }
  }

  for (const row of queryRows(`
    SELECT c.id, c.name, c.slug, c.customer_group_id, c.data, g.name AS group_name
    FROM customers c
    LEFT JOIN customer_groups g ON g.id = c.customer_group_id
  `)) {
    const customerId = asId(row.id);
    if (customerId == null) continue;
    const groupId = asId(row.customer_group_id);
    const customerName = asText(row.name) || asText(row.group_name);
    if (!customerName) continue;
    const aliases: string[] = [];
    pushAlias(aliases, row.name);
    pushAlias(aliases, row.slug);
    pushAlias(aliases, row.group_name);
    aliases.push(...parseProfileAliases(row.data));
    for (const alias of aliases) {
      const normalizedAlias = normalizeAlias(alias);
      candidates.push({
        alias,
        normalizedAlias,
        customerId,
        customerGroupId: groupId,
        customerName,
      });
    }
  }

  return candidates.filter((candidate) => candidate.normalizedAlias.length >= 2);
}

export function resolveKnowledgeCustomerScope(query: string): KnowledgeCustomerScope | null {
  const normalizedQuery = normalizeAlias(query);
  const candidates = buildCandidates();
  const matched = candidates.filter(
    (candidate) =>
      candidate.normalizedAlias.length >= 2 && normalizedQuery.includes(candidate.normalizedAlias),
  );
  if (!matched.length) return null;

  // 最长优先：问题同时出现“上海甲公司”和“甲公司”时，按更长的全称收口。
  const longest = Math.max(...matched.map((candidate) => candidate.normalizedAlias.length));
  const topMatches = matched.filter(
    (candidate) => candidate.normalizedAlias.length === longest,
  );

  // 同一最长别名若对应多个客户（重名/别名冲突），无法唯一匹配，宁可不收口。
  const scopes = new Map<string, CustomerCandidate[]>();
  for (const candidate of topMatches) {
    const key =
      candidate.customerGroupId != null ? `g:${candidate.customerGroupId}` : `c:${candidate.customerId}`;
    const entries = scopes.get(key) ?? [];
    entries.push(candidate);
    scopes.set(key, entries);
  }
  if (scopes.size !== 1) return null;

  const scopeCandidates = [...scopes.values()][0];
  // 优先保留能落到具体 customers.id 的候选，便于 chunk 级 customer_id 过滤。
  const chosen = scopeCandidates.find((candidate) => candidate.customerId != null) ?? scopeCandidates[0];
  return {
    customerId: chosen.customerId,
    customerGroupId: chosen.customerGroupId,
    customerName: chosen.customerName,
    matchedAlias: chosen.alias,
  };
}

/**
 * 问题里点名了“X客户/公司/集团”，但库中找不到对应实体时返回该称呼。
 * 上层据此返回“该客户暂无此类数据”，而不是退化成全局检索拿其他客户资料。
 */
export function detectUnmatchedCustomerMention(query: string): string | null {
  const cleaned = query
    .trim()
    .replace(/^(请问|帮我|帮忙|查一下|查询一下|查询|看一下|看看|告诉我|想知道|我想知道|麻烦)/, "")
    .trim();
  const match = cleaned.match(
    /(?:^|[\s，。；;：:,])([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9]{0,5})(客户|公司|集团)/,
  );
  if (!match) return null;
  const name = match[1];
  if (GENERIC_CUSTOMER_PREFIXES.has(name)) return null;
  return `${name}${match[2]}`;
}
