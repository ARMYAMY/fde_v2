import { TechStackProjectSchema, SaveTechStackSchema } from "@contracts/projectTechStack";
import { readProjectTechStack, saveProjectTechStack } from "../application/project/techStack";
import { KeyItemsProjectSchema, KeyItemIdentitySchema, KeyItemCreateSchema, KeyItemUpdateSchema, KeyItemDeleteSchema } from "@contracts/projectKeyItems";
import { ArchitectureReadSchema, ArchitectureCommitSchema, ArchitectureDraftSchema, ArchitectureOperationSchema } from "@contracts/projectArchitecture";
import { readArchitecture, commitArchitecture, discardArchitectureDraft, readArchitectureOperation } from "../application/project/architecture";
import { listProjectKeyItems, readProjectKeyItem, createProjectKeyItem, updateProjectKeyItem, deleteProjectKeyItem } from "../application/project/keyItems";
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
  listProjectMemberOptions,
  listReadableProjects,
  readProjectDetail,
  readProjectOverview,
} from "../application/project/readProject";
import { assertProjectSpaceEnabled } from "../services/featureFlags";
import { updateProject } from "../application/project/updateProject";
import {
  changeProjectBlocked,
  transferProjectOwner,
} from "../application/project/catalog";
import {
  addProjectMember,
  archiveProject,
  changeProjectStage,
  changeProjectStatus,
  convertProject,
  createProject,
  removeProjectMember,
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

function projectOrNotFound<T>(result: T | null): T {
  if (result === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  }
  return result;
}

export const projectRouter = createRouter({
  getTechStack: protectedQuery.input(TechStackProjectSchema).query(({ input, ctx }) => {
    assertProjectSpaceEnabled();
    return readProjectTechStack(actor(ctx.user), input.projectId);
  }),
  saveTechStack: protectedQuery.input(SaveTechStackSchema).mutation(({ input, ctx }) => {
    assertProjectSpaceEnabled();
    return saveProjectTechStack(actor(ctx.user), input);
  }),

  getArchitecture: protectedQuery.input(ArchitectureReadSchema).query(({input,ctx}) =>
    readArchitecture(actor(ctx.user), input.projectId, input.version)),
  saveArchitecture: protectedQuery.input(ArchitectureCommitSchema).mutation(({input,ctx}) =>
    commitArchitecture(actor(ctx.user), input)),
  discardArchitectureDraft: protectedQuery.input(ArchitectureDraftSchema).mutation(({input,ctx}) =>
    discardArchitectureDraft(actor(ctx.user), input)),
  getArchitectureOperation: protectedQuery.input(ArchitectureOperationSchema).query(({input,ctx}) =>
    readArchitectureOperation(actor(ctx.user), input.projectId, input.operationId)),
  listKeyItems: protectedQuery.input(KeyItemsProjectSchema).query(({input,ctx}) => {
    assertProjectSpaceEnabled();
    return listProjectKeyItems(actor(ctx.user),input.projectId);
  }),
  getKeyItem: protectedQuery.input(KeyItemIdentitySchema).query(({input,ctx}) => {
    assertProjectSpaceEnabled();
    return readProjectKeyItem(actor(ctx.user),input);
  }),
  createKeyItem: protectedQuery.input(KeyItemCreateSchema).mutation(({input,ctx}) => {
    assertProjectSpaceEnabled();
    return createProjectKeyItem(actor(ctx.user),input);
  }),
  updateKeyItem: protectedQuery.input(KeyItemUpdateSchema).mutation(({input,ctx}) => {
    assertProjectSpaceEnabled();
    return updateProjectKeyItem(actor(ctx.user),input);
  }),
  deleteKeyItem: protectedQuery.input(KeyItemDeleteSchema).mutation(({input,ctx}) => {
    assertProjectSpaceEnabled();
    return deleteProjectKeyItem(actor(ctx.user),input);
  }),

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
    return listProjectMemberOptions();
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
      return listReadableProjects(actor(ctx.user), input);
    }),

  get: protectedQuery.input(ProjectIdSchema).query(async ({ input, ctx }) => {
    assertProjectSpaceEnabled();
    return projectOrNotFound(await readProjectDetail(actor(ctx.user), input.projectId));
  }),

  getOverview: protectedQuery
    .input(ProjectIdSchema)
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return projectOrNotFound(await readProjectOverview(actor(ctx.user), input.projectId));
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

  changeBlocked: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        blocked: z.boolean(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(500),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return changeProjectBlocked(actor(ctx.user), input);
    }),

  transferOwner: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        ownerUserId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectSpaceEnabled();
      return transferProjectOwner(actor(ctx.user), input);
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
