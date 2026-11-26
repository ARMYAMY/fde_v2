import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { projects, quotes } from "@db/schema";
import { quoteContracts } from "../services/quoteContractSchema";

/**
 * 报价/合同读权限的 SQL 范围谓词。
 *
 * 规则与项目模块保持一致（见 api/services/projectPolicy.ts）：
 * - internal 项目：全员可读
 * - restricted 项目：有效成员可读
 * - confidential 项目：项目负责人或 canViewConfidential=1 的成员可读
 * - 未关联项目的报价：登录用户可读（只读；改/删/导出仍限负责人与管理员）
 * 管理员与授权审批人（readAll）不加范围条件。
 */
export type AccessActor = { id: number; role: string };

type ProjectIdColumn = SQL | SQLiteColumn;

function projectReadScope(actor: AccessActor, projectIdColumn: ProjectIdColumn): SQL | undefined {
  if (actor.role === "admin") return undefined;
  return sql`EXISTS (
    SELECT 1
    FROM projects p_scope
    WHERE p_scope.id = ${projectIdColumn}
      AND (
        p_scope.access_level = 'internal'
        OR EXISTS (
          SELECT 1
          FROM project_members pm_scope
          WHERE pm_scope.project_id = p_scope.id
            AND pm_scope.user_id = ${actor.id}
            AND pm_scope.left_at IS NULL
            AND (
              p_scope.access_level <> 'confidential'
              OR pm_scope.role = 'owner'
              OR pm_scope.can_view_confidential = 1
            )
        )
      )
  )`;
}

/** 项目列表/详情使用的范围谓词（与原先 projectRepository.projectScope 同口径）。 */
export function projectScope(actor: AccessActor): SQL | undefined {
  if (actor.role === "admin") return undefined;
  return sql`(
    ${projects.accessLevel} = 'internal'
    OR EXISTS (
      SELECT 1
      FROM project_members pm_scope_read
      WHERE pm_scope_read.project_id = ${projects.id}
        AND pm_scope_read.user_id = ${actor.id}
        AND pm_scope_read.left_at IS NULL
        AND (
          ${projects.accessLevel} <> 'confidential'
          OR pm_scope_read.role = 'owner'
          OR pm_scope_read.can_view_confidential = 1
        )
    )
  )`;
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
  const projectPredicate = projectReadScope(actor, columns.projectId) ?? sql`1 = 1`;
  return sql`(${columns.ownerUserId} = ${actor.id} OR ${columns.projectId} IS NULL OR ${projectPredicate})`;
}

/** 合同列表：合同所属报价负责人、未挂项目（视同 internal）或项目可读者。 */
export function contractScope(actor: AccessActor, options: { readAll?: boolean } = {}): SQL | undefined {
  if (actor.role === "admin" || options.readAll) return undefined;
  const projectPredicate = projectReadScope(actor, sql`q_scope.project_id`) ?? sql`1 = 1`;
  return sql`EXISTS (
    SELECT 1
    FROM quotes q_scope
    WHERE q_scope.id = ${quoteContracts.quoteId}
      AND (q_scope.owner_user_id = ${actor.id} OR q_scope.project_id IS NULL OR ${projectPredicate})
  )`;
}
