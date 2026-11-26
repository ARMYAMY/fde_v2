/**
 * 报价 ↔ 客户主档关联服务：模糊匹配（normalize 后双向 contains）、
 * 建单/改抬头自动回填 customerGroupId、按客户维度列报价。
 * 只动 quotes.customer_group_id 与审计事件，绝不改金额、版本、审批状态。
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { customerGroups, quoteEvents, quotes, users } from "@db/schema";
import { getDb, getSqliteClient } from "../queries/connection";
import { migrateQuoteDeleteSchema } from "@db/quote-delete-schema";
import { TRPCError } from "@trpc/server";
import { quoteReadScopeFor } from "./quoteAccess";

/** 与 api/routers/customerGroup.ts normalizeName 同规则：去空格、小写、全角转半角。 */
export function normalizeCustomerName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s ]+/g, "")
    .replace(/[（）]/g, (m) => (m === "（" ? "(" : ")"))
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function matchCustomerGroup(
  name: string,
  groups: Array<{ id: number; name: string; normalizedName: string }>
): { id: number; name: string } | null {
  const key = normalizeCustomerName(name);
  if (!key) return null;
  const exact = groups.find((g) => g.normalizedName === key);
  if (exact) return { id: exact.id, name: exact.name };
  // 模糊：客户主档规范化名包含输入，或输入包含主档规范化名（「京东方」命中「京东方集团」）
  const fuzzy = groups.find((g) => g.normalizedName && (g.normalizedName.includes(key) || key.includes(g.normalizedName)));
  return fuzzy ? { id: fuzzy.id, name: fuzzy.name } : null;
}

/** 全量客户主档（customer_groups），供匹配用。 */
export function listCustomerGroupsForMatch(): Array<{ id: number; name: string; normalizedName: string }> {
  return getDb()
    .select({ id: customerGroups.id, name: customerGroups.name, normalizedName: customerGroups.normalizedName })
    .from(customerGroups)
    .all();
}

/**
 * 建单时的自动回填：customerGroupId 未传时按 customerName 模糊匹配主档。
 * 返回应落库的 customerGroupId（可为 null）；由调用方在既有 insert 流程里使用。
 */
export function resolveCustomerGroupId(customerName: string, customerGroupId?: number | null): number | null {
  if (customerGroupId != null) return customerGroupId;
  const match = matchCustomerGroup(customerName, listCustomerGroupsForMatch());
  return match?.id ?? null;
}

/**
 * 回填存量报价的 customer_group_id（幂等）：
 * - 只处理 customer_group_id IS NULL 且客户名命中主档的行；
 * - 每条写一条 quote_events 审计（customer_linked）；
 * - 事务包裹；返回 { matched, updated, details }。
 * 供迁移脚本与「未迁移兜底」共用。
 */
export function backfillQuoteCustomerLinks(): { matched: number; updated: number; details: Array<{ quoteId: number; quoteNo: string; customerName: string; customerGroupId: number; groupName: string }> } {
  const db = getDb();
  const groups = listCustomerGroupsForMatch();
  const rows = db
    .select({ id: quotes.id, quoteNo: quotes.quoteNo, customerName: quotes.customerName })
    .from(quotes)
    .where(isNull(quotes.customerGroupId))
    .all();
  const details: Array<{ quoteId: number; quoteNo: string; customerName: string; customerGroupId: number; groupName: string }> = [];
  for (const row of rows) {
    const match = matchCustomerGroup(row.customerName, groups);
    if (!match) continue;
    db.transaction(tx => {
      tx.update(quotes)
        .set({ customerGroupId: match.id, updatedAt: new Date() })
        .where(and(eq(quotes.id, row.id), isNull(quotes.customerGroupId)))
        .run();
      tx.insert(quoteEvents).values({
        quoteId: row.id,
        revisionNo: null,
        eventType: "customer_linked",
        summary: `按客户名「${row.customerName}」自动关联客户主档「${match.name}」`,
        metadataJson: { customerName: row.customerName, customerGroupId: match.id, groupName: match.name, source: "backfill" },
        actorUserId: null,
        createdAt: new Date(),
      }).run();
    });
    details.push({ quoteId: row.id, quoteNo: row.quoteNo, customerName: row.customerName, customerGroupId: match.id, groupName: match.name });
  }
  return { matched: rows.length, updated: details.length, details };
}

/** 客户维度报价列表：该客户组下当前账号可见的报价（含草稿/待审批/已成交/落选）。 */
export async function listQuotesByCustomerGroup(actor: { id: number; role: string }, customerGroupId: number, limit = 100) {
  if (!Number.isSafeInteger(customerGroupId) || customerGroupId <= 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "客户 ID 无效" });
  }
  // 旧库可能还没跑过软删除迁移；列表查询会引用 deleted_at，先补齐列。
  migrateQuoteDeleteSchema(getSqliteClient());
  const db = getDb();
  const scope = await quoteReadScopeFor(actor);
  const group = db
    .select({ id: customerGroups.id, name: customerGroups.name })
    .from(customerGroups)
    .where(eq(customerGroups.id, customerGroupId))
    .limit(1)
    .get();
  if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "客户主档不存在" });
  const rows = await db
    .select({
      id: quotes.id,
      quoteNo: quotes.quoteNo,
      title: quotes.title,
      customerName: quotes.customerName,
      status: quotes.status,
      currentRevisionNo: quotes.currentRevisionNo,
      totalCents: quotes.totalCents,
      projectId: quotes.projectId,
      ownerUserId: quotes.ownerUserId,
      ownerName: users.displayName,
      ownerUsername: users.username,
      createdAt: quotes.createdAt,
      updatedAt: quotes.updatedAt,
    })
    .from(quotes)
    .leftJoin(users, eq(quotes.ownerUserId, users.id))
    // 报价软删除：客户维度列表同样默认不返回回收站里的报价。
    .where(and(eq(quotes.customerGroupId, customerGroupId), isNull(quotes.deletedAt), ...(scope ? [scope] : [])))
    .orderBy(desc(sql`coalesce(${quotes.updatedAt}, 0)`), desc(quotes.id))
    .limit(Math.max(1, Math.min(200, limit)));
  return { customerGroup: group, items: rows };
}
