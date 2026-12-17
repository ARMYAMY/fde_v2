import { approvedProjectScope, availableObject } from "../../db/repositories/access/grants";
import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { projects, quotes } from "@db/schema";
import { quoteContracts } from "../services/quoteContractSchema";

/**
 * 报价/合同读权限的 SQL 范围谓词。
 *
 * 规则与项目模块保持一致（见 api/services/projectPolicy.ts）：
 * - internal 项目：全员可读
 * - restricted 项目：有效成员或该项目获批只读者可读
 * - confidential 项目：项目负责人或 canViewConfidential=1 的成员可读
 * - 未关联项目的报价：登录用户可读（只读；改/删/导出仍限负责人与管理员）
 * 管理员与授权审批人（readAll）不加范围条件。
 */
export type AccessActor = { id: number; role: string };

type ProjectIdColumn = SQL | SQLiteColumn;

/** SQL counterpart of domain/project/access.ts. Unknown levels grant no member access. */
function readableProject(actor: AccessActor, id: ProjectIdColumn, level: ProjectIdColumn, owner: ProjectIdColumn, includeGrants = true): SQL {
  return sql`(${availableObject("project", id) ?? sql`1`} AND (
    ${level} = 'internal'
    OR (${level} = 'restricted' AND ${includeGrants ? approvedProjectScope(actor.id, id) : sql`0`})
    OR (${level} = 'confidential' AND ${owner} = ${actor.id})
    OR EXISTS (
      SELECT 1 FROM project_members pm_scope
      WHERE pm_scope.project_id = ${id}
        AND pm_scope.user_id = ${actor.id}
        AND pm_scope.left_at IS NULL
        AND (
          ${level} = 'restricted'
          OR (${level} = 'confidential' AND (pm_scope.role = 'owner' OR pm_scope.can_view_confidential = 1))
        )
    )
  ))`;
}

function projectReadScope(actor: AccessActor, projectIdColumn: ProjectIdColumn): SQL {
  return sql`EXISTS (
    SELECT 1 FROM projects p_scope
    WHERE p_scope.id = ${projectIdColumn}
      AND ${readableProject(actor, sql`p_scope.id`, sql`p_scope.access_level`, sql`p_scope.owner_user_id`)}
  )`;
}

// Creating a quote is not a read. A grant must not expand the set of writable links.
export function quoteProjectLinkScope(actor: AccessActor): SQL | undefined {
  if (actor.role === "admin") return availableObject("project", projects.id);
  return readableProject(actor, projects.id, projects.accessLevel, projects.ownerUserId, false);
}

export function projectScope(actor: AccessActor): SQL | undefined {
  if (actor.role === "admin") return availableObject("project", projects.id);
  return readableProject(actor, projects.id, projects.accessLevel, projects.ownerUserId);
}

/** 报价列表/详情：负责人、未挂项目（视同 internal）或项目可读者。columns 允许传入带表别名的列（如记忆检索里的 q.*）。 */
export function quoteScope(
  actor: AccessActor,
  options: { readAll?: boolean } = {},
  columns: { ownerUserId: ProjectIdColumn; projectId: ProjectIdColumn } = {
    ownerUserId: quotes.ownerUserId,
    projectId: quotes.projectId,
  },
): SQL | undefined {
  if (actor.role === "admin" || options.readAll) return undefined;
  const projectPredicate = projectReadScope(actor, columns.projectId);
  return sql`(${columns.ownerUserId} = ${actor.id} OR ${columns.projectId} IS NULL OR ${projectPredicate})`;
}

/** 合同列表：合同所属报价负责人、未挂项目（视同 internal）或项目可读者。 */
export function contractScope(actor: AccessActor, options: { readAll?: boolean } = {}): SQL | undefined {
  if (actor.role === "admin" || options.readAll) return undefined;
  const projectPredicate = projectReadScope(actor, sql`q_scope.project_id`);
  return sql`EXISTS (
    SELECT 1
    FROM quotes q_scope
    WHERE q_scope.id = ${quoteContracts.quoteId}
      AND (q_scope.owner_user_id = ${actor.id} OR q_scope.project_id IS NULL OR ${projectPredicate})
  )`;
}
