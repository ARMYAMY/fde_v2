import { TRPCError } from "@trpc/server";
import { env } from "../lib/env";

export function assertVisitAiAnalysisEnabled() {
  if (!env.visitAiAnalysisEnabled) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "拜访AI分析功能当前已关闭，原始资料仍会正常保存",
    });
  }
}

export function assertProjectSpaceEnabled() {
  if (!env.featureProjectSpace) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目空间功能当前未启用",
    });
  }
}

export function assertLegacyAssignmentEnabled() {
  if (!env.featureLegacyAssignment) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "历史资料归属功能当前未启用",
    });
  }
}

export function assertProjectMemoryWriteEnabled() {
  if (!env.featureProjectMemoryWrite) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目记忆写入功能当前未启用",
    });
  }
}

export function assertProjectDocumentParseEnabled() {
  if (!env.featureProjectDocumentParse) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目资料解析功能当前未启用",
    });
  }
}

export function assertAiAudience(user: { role: string }) {
  if (env.projectMemoryAiAudience === "admin" && user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "AI项目记忆当前仅向管理员试点开放",
    });
  }
}

export function assertProjectMemoryAiEnabled() {
  if (!env.featureProjectMemoryAi) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "AI项目记忆功能当前未启用",
    });
  }
}

export function assertProjectAiOrganizerEnabled() {
  if (!env.featureProjectAiOrganizer) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "整体AI项目助理当前未启用",
    });
  }
}

export function assertProjectMemorySearchEnabled() {
  if (!env.featureProjectMemorySearch) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目记忆搜索当前未启用",
    });
  }
}

export function assertProjectTimelineDigestEnabled() {
  if (!env.featureProjectTimelineDigest) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目进展视图当前未启用",
    });
  }
}

export function assertProjectPlanEnabled() {
  if (!env.featureProjectPlan) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目计划功能当前未启用",
    });
  }
}

export function assertProjectDeliveryEnabled() {
  if (!env.featureProjectDelivery) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "项目交付版本功能当前未启用",
    });
  }
}

export function assertProjectGithubSyncEnabled() {
  if (!env.featureProjectGithubSync) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "GitHub只读同步当前未启用",
    });
  }
}
