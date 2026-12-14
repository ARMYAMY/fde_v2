import { eq, inArray } from "drizzle-orm";
import { customerGroups, projects, stages, users } from "../../schema";
import type { AppTransaction } from "../../../api/queries/connection";

/** Called only inside the authorized inventory transaction, with IDs from its scoped rows. */
export function readExportDisplay(tx: AppTransaction, projectId: number, userIds: number[]) {
  const display = tx.select({ customerName: customerGroups.name, stageName: stages.name })
    .from(projects)
    .innerJoin(customerGroups, eq(customerGroups.id, projects.customerGroupId))
    .leftJoin(stages, eq(stages.id, projects.stageId))
    .where(eq(projects.id, projectId)).get();
  if (!display) throw Error("无法读取项目客户信息");

  // A previous uploader, owner or collaborator can still be named on a current record.
  const ids = [...new Set(userIds)].sort((a, b) => a - b);
  const people = [];
  for (let start = 0; start < ids.length; start += 500) {
    people.push(...tx.select({ userId: users.id, username: users.username, displayName: users.displayName })
      .from(users).where(inArray(users.id, ids.slice(start, start + 500))).orderBy(users.id).all());
  }
  return { ...display, people };
}
