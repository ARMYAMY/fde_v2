import { consumeProjectReservationIn, type ProjectReservationKey } from "../knowledge-pack/projectMaterials";
import { desc, like } from "drizzle-orm";
import { projects, projectMembers } from "@db/schema";
import type { z } from "zod";
import type { ProjectCreateSchema } from "@contracts/project";
import type { ProjectActor } from "../../../domain/project/access";
import { enqueueDomainEvent } from "../../../api/services/domainOutbox";
import { writeAudit, writeStateHistory, type ProjectWriteTransaction as ProjectTx } from "../../../api/repositories/projectWriteRepository";

function projectCode(tx: ProjectTx) {
  const year = new Date().getFullYear();
  const prefix = `FDE-${year}-`;
  const latest = tx
    .select({ code: projects.code })
    .from(projects)
    .where(like(projects.code, `${prefix}%`))
    .orderBy(desc(projects.code))
    .limit(1)
    .get();
  const sequence = latest
    ? Number.parseInt(latest.code.slice(prefix.length), 10) + 1
    : 1;
  return `${prefix}${String(Number.isFinite(sequence) ? sequence : 1).padStart(4, "0")}`;
}

// Caller validates actor, customer and optional stage before entering this shared insert.
type CreateInput = z.infer<typeof ProjectCreateSchema>;
export type VerifiedReservation = { key: ProjectReservationKey; projectId: number };

// The reservation travels separately from ProjectCreateSchema. Only #382 can supply
// the ID to the insert after checking the actor, review, request and high-water mark.
export function insertProject(tx: ProjectTx, actor: ProjectActor, input: CreateInput, reservation?: VerifiedReservation): typeof projects.$inferSelect {
  if (!reservation) return createRow(tx, actor, input);
  if (reservation.key.actorId !== actor.id) throw new Error("项目预留账号不一致");
  let created: typeof projects.$inferSelect | undefined;
  consumeProjectReservationIn(tx, reservation.key, {
    projectId: reservation.projectId, customerGroupId: input.customerGroupId,
  }, id => {
    created = createRow(tx, actor, input, id);
    return created.id;
  });
  if (!created) throw new Error("项目预留未消费");
  return created;
}

function createRow(tx: ProjectTx, actor: ProjectActor, input: CreateInput, reservedId?: number) {
    const code = projectCode(tx);
    const created = tx
      .insert(projects)
      .values({
        ...(reservedId === undefined ? {} : { id: reservedId }),
        code,
        customerGroupId: input.customerGroupId,
        name: input.name,
        businessType: input.businessType,
        stageId: input.stageId ?? null,
        accessLevel: input.accessLevel,
        objective: input.objective ?? null,
        ownerUserId: input.ownerUserId,
        riskLevel: input.riskLevel,
        startAt: input.startAt ?? null,
        dueAt: input.dueAt ?? null,
      })
      .returning()
      .get();
    tx.insert(projectMembers)
      .values({
        projectId: created.id,
        userId: input.ownerUserId,
        // 负责人身份由 projects.owner_user_id 决定；成员角色记录实际工作职责。
        role: input.ownerMemberRole ?? "fde",
        canViewConfidential: 1,
        createdBy: actor.id,
      })
      .run();
    writeStateHistory(tx, created.id, "created", actor.id, null, {
      businessType: created.businessType,
      status: created.status,
      stageId: created.stageId,
      ownerUserId: created.ownerUserId,
      accessLevel: created.accessLevel,
    });
    writeAudit(tx, actor.id, "project", created.id, "project.created", null, {
      code: created.code,
      customerGroupId: created.customerGroupId,
      ownerUserId: created.ownerUserId,
    });
    enqueueDomainEvent(tx, {
      eventType: "project.created",
      aggregateType: "project",
      aggregateId: created.id,
      aggregateVersion: created.version,
      payload: {
        projectId: created.id,
        customerGroupId: created.customerGroupId,
      },
    });
    return created;
}
