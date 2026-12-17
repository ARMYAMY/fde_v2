import { hasProjectGrant } from "../../db/repositories/access/grants";
import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { quotes, users } from "@db/schema";
import { getDb } from "../queries/connection";
import { getActiveMembership, getProjectRow } from "../repositories/projectRepository";
import { contractScope, quoteScope } from "../repositories/accessScope";
import { loadPermissionGrants } from "./permissionGrants";
import { quoteContracts } from "./quoteContractSchema";
import {
  canReadQuote,
  hasDomainReadAll,
  type AccessActor,
  type PermissionGrants,
  type QuoteProjectContext,
  type QuoteResource,
} from "./quoteAccessPolicy";

/** 报价读权限的 DB 装配层：策略规则在 quoteAccessPolicy，SQL 范围在 accessScope。 */

/** 后台任务只带 userId 时，用它还原访问主体（角色变化立即生效）。 */
export async function loadAccessActor(userId: number): Promise<AccessActor | null> {
  const rows = await getDb()
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function loadQuoteProjectContext(
  actor: AccessActor,
  quote: QuoteResource,
): Promise<QuoteProjectContext> {
  if (quote.projectId === null) return null;
  const project = await getProjectRow(actor, quote.projectId);
  if (!project) return null;
  const membership = await getActiveMembership(quote.projectId, actor.id);
  return {
    project: { ownerUserId: project.ownerUserId, accessLevel: project.accessLevel,
      approvedReaderId: hasProjectGrant(actor.id, project.id) ? actor.id : undefined },
    membership: membership
      ? { role: membership.role, canViewConfidential: membership.canViewConfidential }
      : null,
  };
}

export async function loadQuoteAccess(actor: AccessActor, quoteId: number) {
  const rows = await getDb()
    .select({ id: quotes.id, ownerUserId: quotes.ownerUserId, projectId: quotes.projectId })
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .limit(1);
  const quote = rows[0];
  if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在或无权访问" });
  const grants = await loadPermissionGrants(actor.id);
  const projectContext = await loadQuoteProjectContext(actor, quote);
  return { quote, projectContext, grants } satisfies {
    quote: QuoteResource;
    projectContext: QuoteProjectContext;
    grants: PermissionGrants;
  };
}

/** 读不可用统一返回 NOT_FOUND，避免泄露“报价是否存在”。 */
export async function assertQuoteReadable(actor: AccessActor, quoteId: number): Promise<void> {
  const { quote, projectContext, grants } = await loadQuoteAccess(actor, quoteId);
  if (!canReadQuote(actor, quote, projectContext, grants)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在或无权访问" });
  }
}

// Preserve existing participation paths, excluding only the project read grant.
export async function assertQuoteContribution(actor: AccessActor, quoteId: number) {
  const { quote, projectContext, grants } = await loadQuoteAccess(actor, quoteId);
  const independent = projectContext && {
    ...projectContext,
    project: { ownerUserId: projectContext.project.ownerUserId, accessLevel: projectContext.project.accessLevel },
  };
  if (canReadQuote(actor, quote, independent, grants)) return;
  if (!canReadQuote(actor, quote, projectContext, grants)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在或无权访问" });
  }
  throw new TRPCError({ code: "FORBIDDEN", message: "项目只读授权不能写入共享反馈或批注" });
}

export async function hasQuoteReadAll(actor: AccessActor) {
  return hasDomainReadAll(await loadPermissionGrants(actor.id));
}

/** 合同入口（AI 审查/问答等）统一按“所属报价可读”判断。 */
async function contractQuoteId(contractId: number) {
  const rows = await getDb()
    .select({ quoteId: quoteContracts.quoteId })
    .from(quoteContracts)
    .where(eq(quoteContracts.id, contractId))
    .limit(1);
  const contract = rows[0];
  if (!contract) throw new TRPCError({ code: "NOT_FOUND", message: "合同不存在或无权访问" });
  return contract.quoteId;
}

export async function assertContractReadable(actor: AccessActor, contractId: number): Promise<void> {
  await assertQuoteReadable(actor, await contractQuoteId(contractId));
}

export async function assertContractContribution(actor: AccessActor, contractId: number) {
  await assertQuoteContribution(actor, await contractQuoteId(contractId));
}

export async function quoteReadScopeFor(actor: AccessActor) {
  const grants = await loadPermissionGrants(actor.id);
  return quoteScope(actor, { readAll: hasDomainReadAll(grants) });
}

export async function contractReadScopeFor(actor: AccessActor) {
  const grants = await loadPermissionGrants(actor.id);
  return contractScope(actor, { readAll: hasDomainReadAll(grants) });
}
