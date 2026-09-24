import { and, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { getDb } from "../queries/connection";
import { actionItems, groupRoleAssignments, milestones } from "@db/schema";

function localDate(offsetDays = 0) {
  const now = new Date();
  now.setDate(now.getDate() + offsetDays);
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export async function checkDueMilestones() {
  const db = getDb();
  const today = localDate();
  const threshold = localDate(3);
  const due = await db
    .select()
    .from(milestones)
    .where(
      and(
        isNotNull(milestones.customerGroupId),
        lte(milestones.date, threshold),
        inArray(milestones.status, ["upcoming", "in_progress", "overdue"]),
      ),
    );
  const roles = await db.select().from(groupRoleAssignments);
  let created = 0;
  let overdueUpdated = 0;

  for (const milestone of due) {
    if (milestone.customerGroupId == null) continue;
    const existing = await db
      .select()
      .from(actionItems)
      .where(and(eq(actionItems.sourceType, "milestone"), eq(actionItems.sourceRefId, milestone.id)))
      .limit(1);
    const assignee = roles.find(
      (role) => role.customerGroupId === milestone.customerGroupId && role.role === "project_manager",
    ) ?? roles.find(
      (role) => role.customerGroupId === milestone.customerGroupId && role.role === "sales",
    );
    if (!existing[0]) {
      await db.insert(actionItems).values({
        customerGroupId: milestone.customerGroupId,
        sourceVisitId: milestone.customerId,
        fingerprint: `milestone:${milestone.id}`,
        content: `里程碑提醒：${milestone.title}`,
        owner: "us",
        dueDate: milestone.date,
        assigneeUserId: assignee?.userId ?? null,
        assignedAt: assignee ? new Date() : null,
        priority: milestone.date < today ? "high" : "medium",
        sourceType: "milestone",
        sourceRefId: milestone.id,
        status: "open",
        statusSource: "system",
        evidenceQuote: milestone.note,
      });
      created++;
    } else {
      const content = `里程碑提醒：${milestone.title}`;
      const priority = milestone.date < today ? "high" : "medium";
      const assigneeUserId = existing[0].assigneeUserId ?? assignee?.userId ?? null;
      const changed = existing[0].content !== content
        || existing[0].dueDate !== milestone.date
        || existing[0].priority !== priority
        || existing[0].evidenceQuote !== milestone.note
        || existing[0].assigneeUserId !== assigneeUserId;
      if (changed) {
        await db.update(actionItems)
          .set({
            content,
            dueDate: milestone.date,
            priority,
            evidenceQuote: milestone.note,
            assigneeUserId,
            assignedAt: existing[0].assignedAt ?? (assignee ? new Date() : null),
            updatedAt: new Date(),
            version: sql`${actionItems.version} + 1`,
          })
          .where(eq(actionItems.id, existing[0].id));
      }
    }
    if (milestone.date < today && milestone.status !== "overdue") {
      await db.update(milestones)
        .set({ status: "overdue", updatedAt: new Date() })
        .where(eq(milestones.id, milestone.id));
      overdueUpdated++;
    }
  }
  return { scanned: due.length, created, overdueUpdated };
}

export async function closeMilestoneTask(milestoneId: number, status: "done" | "cancelled") {
  const db = getDb();
  await db.update(actionItems)
    .set({
      status,
      statusSource: "system",
      completedAt: status === "done" ? new Date() : null,
      updatedAt: new Date(),
      version: sql`${actionItems.version} + 1`,
    })
    .where(
      and(
        eq(actionItems.sourceType, "milestone"),
        eq(actionItems.sourceRefId, milestoneId),
        inArray(actionItems.status, ["open", "in_progress", "overdue"]),
      ),
    );
}

export async function reopenMilestoneTask(milestoneId: number) {
  const db = getDb();
  await db.update(actionItems)
    .set({
      status: "open",
      statusSource: "system",
      completedAt: null,
      updatedAt: new Date(),
      version: sql`${actionItems.version} + 1`,
    })
    .where(
      and(
        eq(actionItems.sourceType, "milestone"),
        eq(actionItems.sourceRefId, milestoneId),
        inArray(actionItems.status, ["done", "cancelled"]),
      ),
    );
  await checkDueMilestones();
}

export async function syncMilestoneTaskDetails(milestoneId: number) {
  const db = getDb();
  const milestone = await db.select().from(milestones).where(eq(milestones.id, milestoneId)).limit(1);
  if (!milestone[0]) return;
  await db.update(actionItems)
    .set({
      content: `里程碑提醒：${milestone[0].title}`,
      dueDate: milestone[0].date,
      priority: milestone[0].date < localDate() ? "high" : "medium",
      evidenceQuote: milestone[0].note,
      updatedAt: new Date(),
      version: sql`${actionItems.version} + 1`,
    })
    .where(and(eq(actionItems.sourceType, "milestone"), eq(actionItems.sourceRefId, milestoneId)));
}
