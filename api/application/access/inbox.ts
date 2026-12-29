import { TRPCError } from "@trpc/server";
import type { InboxQuery } from "@contracts/accessInbox";
import { pendingCount, readInbox } from "../../../db/repositories/access/inbox";

export function accessInbox(actor: { id: number; role: string }, query: InboxQuery) {
  const result = query.view === "all" && actor.role !== "admin" ? null : readInbox(actor.id, query);
  if (!result) throw new TRPCError({ code: "FORBIDDEN", message: "需要管理员权限" });
  return result;
}

export function accessBadge(actorId: number) {
  return { pendingCount: pendingCount(actorId) };
}
