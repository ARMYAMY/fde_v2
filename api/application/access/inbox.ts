import type { InboxQuery } from "@contracts/accessInbox";
import { pendingCount, readInbox } from "../../../db/repositories/access/inbox";

export function personalAccessInbox(actorId: number, query: InboxQuery) {
  return readInbox(actorId, query);
}

export function accessBadge(actorId: number) {
  return { pendingCount: pendingCount(actorId) };
}
