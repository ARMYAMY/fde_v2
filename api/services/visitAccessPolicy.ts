import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { customers, groupRoleAssignments } from "@db/schema";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import { getDb } from "../queries/connection";

export type VisitActor = { id: number; role: string };

export function canReadRawDataFor(
  actor: VisitActor,
  input: { creatorUserId: number | null; assignedUserIds: number[] }
) {
  return (
    actor.role === "admin" ||
    input.creatorUserId === actor.id ||
    input.assignedUserIds.includes(actor.id)
  );
}

export function canReviewVisitFor(
  actor: VisitActor,
  input: { creatorUserId: number | null; projectManagerUserIds: number[] }
) {
  if (actor.role === "admin") return true;
  if (input.projectManagerUserIds.length > 0) {
    return input.projectManagerUserIds.includes(actor.id);
  }
  return input.creatorUserId === actor.id;
}

async function getVisitOrThrow(customerId: number) {
  const visit = await getDb()
    .select({
      id: customers.id,
      userId: customers.userId,
      customerGroupId: customers.customerGroupId,
      source: customers.source,
    })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  if (!visit[0]) throw new TRPCError({ code: "NOT_FOUND", message: "拜访记录不存在" });
  return visit[0];
}

export async function canReadVisitRawData(actor: VisitActor, customerId: number): Promise<boolean> {
  const visit = await getVisitOrThrow(customerId);
  const assignments = visit.customerGroupId
    ? await getDb()
        .select({ userId: groupRoleAssignments.userId })
        .from(groupRoleAssignments)
        .where(eq(groupRoleAssignments.customerGroupId, visit.customerGroupId))
    : [];
  return canReadRawDataFor(actor, {
    creatorUserId: visit.userId,
    assignedUserIds: assignments.map((assignment) => assignment.userId),
  });
}

export async function assertCanReadVisitRawData(actor: VisitActor, customerId: number) {
  if (!(await canReadVisitRawData(actor, customerId))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "无权查看或处理该拜访的原始资料" });
  }
}

export async function assertCanUseLegacyAnalysis(actor: VisitActor, customerId: number) {
  await assertCanReadVisitRawData(actor, customerId);
  if ((await getVisitOrThrow(customerId)).source === PENDING_VISIT_MATERIALS) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该拜访资料已保存，等待整理" });
  }
}

export async function canReviewVisit(actor: VisitActor, customerId: number): Promise<boolean> {
  const visit = await getVisitOrThrow(customerId);
  const projectManagers = visit.customerGroupId
    ? await getDb()
        .select({ userId: groupRoleAssignments.userId })
        .from(groupRoleAssignments)
        .where(
          and(
            eq(groupRoleAssignments.customerGroupId, visit.customerGroupId),
            eq(groupRoleAssignments.role, "project_manager")
          )
        )
    : [];
  return canReviewVisitFor(actor, {
    creatorUserId: visit.userId,
    projectManagerUserIds: projectManagers.map((assignment) => assignment.userId),
  });
}

export async function assertCanReviewVisit(actor: VisitActor, customerId: number) {
  if (!(await canReviewVisit(actor, customerId))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有项目经理、拜访创建人或管理员可以确认" });
  }
}
