import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  ProjectBusinessTypeSchema,
  ProjectCreateSchema,
  ProjectStatusSchema,
  ProjectUpdateSchema,
} from "@contracts/project";
import { createRouter, protectedQuery } from "../middleware";
import { env } from "../lib/env";
import {
  getActiveMembership,
  getProjectOverviewCounts,
  getProjectDisplay,
  getProjectRow,
  listProjectMembers,
  listApprovedProjectUsers,
  listProjects,
  listProjectStateHistory,
} from "../repositories/projectRepository";
import { assertProjectSpaceEnabled } from "../services/featureFlags";
import { canEditProject, canManageProject } from "../services/projectPolicy";
import {
  addProjectMember,
  archiveProject,
  changeProjectStage,
  changeProjectStatus,
  convertProject,
  createProject,
  removeProjectMember,
  updateProject,
  updateProjectMember,
} from "../services/projectService";

const ProjectIdSchema = z.object({ projectId: z.number().int().positive() });
const EditableMemberRoleSchema = z.enum([
  "sales",
  "fde",
  "developer",
  "reviewer",
  "observer",
]);

function actor(user: { id: number; role: string }) {
  return { id: user.id, role: user.role };
}

async function detailFor(
  user: { id: number; role: string },
  projectId: number
) {
  const currentActor = actor(user);
  const project = await getProjectRow(currentActor, projectId);
  if (!project) {
    throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  }
  const membership =
    user.role === "admin"
      ? null
      : await getActiveMembership(projectId, user.id);
  const [members, history, display] = await Promise.all([
    listProjectMembers(projectId),
    listProjectStateHistory(projectId),
    getProjectDisplay(currentActor, projectId),
  ]);
  return {
    project,
    customerName: display?.customerName ?? "",
    ownerName: display?.ownerName ?? "",
    stageName: display?.stageName ?? null,
    stageColor: display?.stageColor ?? null,
    members,
    history,
    abilities: {
      canEdit: canEditProject(currentActor, project, membership),
      canManage: canManageProject(currentActor, project),
    },
  };
}

export const projectRouter = createRouter({
  featureFlags: protectedQuery.query(({ ctx }) => ({
    projectSpace: env.featureProjectSpace,
    legacyAssignment: env.featureLegacyAssignment,
    projectMemoryWrite: env.featureProjectMemoryWrite,
    projectMemorySearch: env.featureProjectMemorySearch,
    projectDocumentParse: env.featureProjectDocumentParse,
    projectMemoryAi: env.featureProjectMemoryAi,
    projectAiOrganizer: env.featureProjectAiOrganizer,
    projectMemoryAiAudience: env.projectMemoryAiAudience,
    projectMemoryAiAvailable:
      env.featureProjectMemoryAi &&
      (env.projectMemoryAiAudience === "owners" || ctx.user.role === "admin"),
    projectAiOrganizerAvailable:
      env.featureProjectAiOrganizer &&
      env.featureProjectMemoryAi &&
      (env.projectMemoryAiAudience === "owners" || ctx.user.role === "admin"),
    projectDocumentParseAvailable:
      env.featureProjectDocumentParse &&
      (env.projectMemoryAiAudience === "owners" || ctx.user.role === "admin"),
    projectTimelineDigest: env.featureProjectTimelineDigest,
    projectPlan: env.featureProjectPlan,
    projectUiV2: env.featureProjectUiV2,
    projectDelivery: env.featureProjectDelivery,
    projectGithubSync: env.featureProjectGithubSync,
  })),

  availableMembers: protectedQuery.query(() => {
    assertProjectSpaceEnabled();
    return listApprovedProjectUsers();
  }),
  list: protectedQuery
    .input(
      z.object({
        cursor: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(100).default(30),
        customerGroupId: z.number().int().positive().optional(),
        businessType: ProjectBusinessTypeSchema.optional(),
        status: ProjectStatusSchema.optional(),
        ownerUserId: z.number().int().positive().optional(),
        search: z.string().trim().max(100).optional(),
      })
    )
    .query(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return listProjects(actor(ctx.user), input);
    }),

  get: protectedQuery.input(ProjectIdSchema).query(({ input, ctx }) => {
    assertProjectSpaceEnabled();
    return detailFor(ctx.user, input.projectId);
  }),

  getOverview: protectedQuery
    .input(ProjectIdSchema)
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      const detail = await detailFor(ctx.user, input.projectId);
      const counts = await getProjectOverviewCounts(input.projectId);
      return { ...detail, counts };
    }),

  create: protectedQuery
    .input(ProjectCreateSchema)
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return createProject(actor(ctx.user), input);
    }),

  update: protectedQuery
    .input(ProjectUpdateSchema)
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return updateProject(actor(ctx.user), input);
    }),

  changeStage: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        stageId: z.number().int().positive().nullable(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(500),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return changeProjectStage(actor(ctx.user), input);
    }),

  convertToProject: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(500),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return convertProject(actor(ctx.user), input);
    }),

  archive: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(500),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return archiveProject(actor(ctx.user), input);
    }),

  changeStatus: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        status: z.enum(["active", "on_hold", "completed"]),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(500),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return changeProjectStatus(actor(ctx.user), input);
    }),

  addMember: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        userId: z.number().int().positive(),
        role: EditableMemberRoleSchema,
        canViewConfidential: z.boolean().default(false),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return addProjectMember(actor(ctx.user), input);
    }),

  updateMember: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        memberId: z.number().int().positive(),
        role: EditableMemberRoleSchema,
        canViewConfidential: z.boolean(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return updateProjectMember(actor(ctx.user), input);
    }),

  removeMember: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        memberId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return removeProjectMember(actor(ctx.user), input);
    }),
});
