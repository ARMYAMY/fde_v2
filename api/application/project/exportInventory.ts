import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  projectExportExecutionSchema,
  type ProjectExportExecution,
} from "../../../contracts/projectExport";
import {
  canEditProject,
  type ProjectActor,
} from "../../../domain/project/access";
import {
  exportPhases,
  originalTotals,
} from "../../../domain/project/exportInventory";
import { withExportReader } from "../../../db/repositories/project/exportInventory";
import { env } from "../../lib/env";
import {
  assertProjectSpaceEnabled,
  assertAiAudience,
  assertProjectMemoryAiEnabled,
  assertProjectPlanEnabled,
} from "../../services/featureFlags";

function authorizedSnapshot(
  actor: ProjectActor,
  projectId: number,
  history: boolean
) {
  assertProjectSpaceEnabled();
  assertProjectPlanEnabled();
  try {
    return withExportReader(projectId, reader => {
      const account = reader.account(actor.id);
      if (account?.status !== "approved")
        throw new TRPCError({ code: "FORBIDDEN", message: "账号已不可用" });
      const current = { id: account.id, role: account.role };
      const project = reader.project(current);
      const membership = reader.membership(current.id) ?? null;
      if (!project || !canEditProject(current, project, membership))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "当前身份没有此项目的导出权限。",
        });
      if (history) {
        assertProjectMemoryAiEnabled();
        assertAiAudience(current);
      }
      const canReadRaw = current.role === "admin" || membership !== null;
      const rows = reader.load(current, project, env.featureProjectGithubSync);
      const phases = exportPhases(rows.requirements);
      const totals = originalTotals(rows.sources, canReadRaw);
      // Bind identity and all six displayed sets, including edits that keep counts unchanged.
      const snapshot = createHash("sha256")
        .update(
          JSON.stringify([
            current,
            canReadRaw,
            rows,
            history ? reader.historyVersions() : null,
          ])
        )
        .digest("hex");
      return { ...rows, phases, canReadRaw, snapshot, ...totals };
    });
  } catch (cause) {
    if (cause instanceof TRPCError) throw cause;
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "导出清单读取失败，请重新加载",
      cause,
    });
  }
}

// The client gets counts, never the working set, file keys, or other members' details.
export function getExportInventory(
  actor: ProjectActor,
  projectId: number,
  history = false
) {
  const data = authorizedSnapshot(actor, projectId, history);
  const { project } = data;
  return {
    project: { id: project.id, code: project.code, name: project.name },
    canExport: true,
    canReadRaw: data.canReadRaw,
    snapshot: data.snapshot,
    fields: [
      project.background,
      project.objective,
      project.scope,
      project.acceptance,
    ].filter(v => v?.trim()).length,
    keyItems: data.keyItems.length,
    stack: data.stack.length,
    architecture: data.architecture.length,
    phases: data.phases.length,
    linkedRequirements: data.phases.reduce(
      (n, g) => n + g.requirementIds.length,
      0
    ),
    requirements: data.requirements.length,
    tasks: data.tasks.length,
    risks: data.risks.length,
    riskImages: data.riskImages.length,
    sources: data.sources.length,
    materials: data.materials,
    bytes: data.bytes,
    repositories: data.repositories.length,
  };
}

// Re-enter after asynchronous file work, before releasing a download.
export function requireExportInventory(
  actor: ProjectActor,
  input: ProjectExportExecution
) {
  const checked = projectExportExecutionSchema.safeParse(input);
  if (!checked.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "请选择有效的导出内容",
    });
  const result = authorizedSnapshot(actor, input.projectId, input.history);
  if (result.snapshot !== input.snapshot)
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目内容已变化，请核对刷新后的清单再导出",
    });
  return result;
}
