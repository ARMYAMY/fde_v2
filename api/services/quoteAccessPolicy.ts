import { AbilityBuilder, createMongoAbility, type MongoAbility } from "@casl/ability";
import { buildProjectAbility, type ProjectMembership, type ProjectResource } from "./projectPolicy";

/**
 * 报价 / 合同的 CASL 权限策略。
 *
 * 与 projectPolicy 的分工：
 * - 项目可读性完全复用 buildProjectAbility，不复制项目规则；
 * - 报价/合同只决定「负责人、项目可读者、授权审批人、管理员」各自能做什么。
 * 列表范围仍走 SQL scope（api/repositories/accessScope.ts），与本文件的规则保持同口径。
 */
export type AccessActor = { id: number; role: string };

export type QuoteResource = {
  ownerUserId: number;
  projectId: number | null;
};

export type QuoteProjectContext = {
  project: ProjectResource;
  membership: ProjectMembership;
} | null;

export const PERMISSIONS = {
  quoteApprove: "quote:approve",
  contractFinalize: "contract:finalize",
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export type PermissionGrants = ReadonlySet<string>;

export type QuoteAction = "read" | "update" | "delete" | "export" | "approve" | "manage";
export type QuoteSubject = "Quote";
export type QuoteAbility = MongoAbility<[QuoteAction, QuoteSubject]>;

export type ContractAction = "read" | "update" | "finalize" | "sign" | "manage";
export type ContractSubject = "Contract";
export type ContractAbility = MongoAbility<[ContractAction, ContractSubject]>;

/** 授权审批人需要看到全部报价/合同才能审批；这是显式授予的读权限，不包含修改权。 */
export function hasDomainReadAll(grants: PermissionGrants) {
  return grants.has(PERMISSIONS.quoteApprove) || grants.has(PERMISSIONS.contractFinalize);
}

function projectAllowsRead(actor: AccessActor, context: QuoteProjectContext) {
  if (!context) return false;
  return buildProjectAbility(actor, context.project, context.membership).can("read", "Project");
}

export function buildQuoteAbility(
  actor: AccessActor,
  quote: QuoteResource,
  projectContext: QuoteProjectContext,
  grants: PermissionGrants = new Set(),
): QuoteAbility {
  const { can, build } = new AbilityBuilder<QuoteAbility>(createMongoAbility);
  if (actor.role === "admin") {
    can("manage", "Quote");
    return build();
  }

  if (quote.ownerUserId === actor.id) {
    can(["read", "update", "delete", "export"], "Quote");
  }
  if (quote.projectId === null || projectAllowsRead(actor, projectContext)) {
    // 未挂项目的报价视同 internal：登录用户可读，但不因此获得改/删/导出权。
    can("read", "Quote");
  }
  if (grants.has(PERMISSIONS.quoteApprove) || grants.has(PERMISSIONS.contractFinalize)) {
    // 任一业务授权都附带域内全局读权，保证审批人能读到待审单据。
    can("read", "Quote");
  }
  if (grants.has(PERMISSIONS.quoteApprove)) {
    can("approve", "Quote");
  }
  return build();
}

export function buildContractAbility(
  actor: AccessActor,
  quote: QuoteResource,
  projectContext: QuoteProjectContext,
  grants: PermissionGrants = new Set(),
): ContractAbility {
  const { can, build } = new AbilityBuilder<ContractAbility>(createMongoAbility);
  if (actor.role === "admin") {
    can("manage", "Contract");
    return build();
  }

  if (quote.ownerUserId === actor.id) {
    can(["read", "update", "finalize", "sign"], "Contract");
  }
  if (quote.projectId === null || projectAllowsRead(actor, projectContext)) {
    // 合同继承报价：未挂项目视同 internal，只开放读。
    can("read", "Contract");
  }
  if (grants.has(PERMISSIONS.contractFinalize) || grants.has(PERMISSIONS.quoteApprove)) {
    // 任一业务授权都附带域内全局读权；定稿/签署只属于合同定稿授权。
    can("read", "Contract");
  }
  if (grants.has(PERMISSIONS.contractFinalize)) {
    can(["finalize", "sign"], "Contract");
  }
  return build();
}

export function canReadQuote(
  actor: AccessActor,
  quote: QuoteResource,
  projectContext: QuoteProjectContext,
  grants: PermissionGrants = new Set(),
) {
  return buildQuoteAbility(actor, quote, projectContext, grants).can("read", "Quote");
}

export function canApproveQuote(actor: AccessActor, grants: PermissionGrants = new Set()) {
  return actor.role === "admin" || grants.has(PERMISSIONS.quoteApprove);
}

export function canFinalizeContract(
  actor: AccessActor,
  quote: QuoteResource,
  projectContext: QuoteProjectContext,
  grants: PermissionGrants = new Set(),
) {
  return buildContractAbility(actor, quote, projectContext, grants).can("finalize", "Contract");
}
