import { createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { OriginalBinding } from "../../../domain/project/libraryTransfer";

type Owner = Readonly<{ userId: number; tokenId: number }>;
export type TransferClaim = Owner & Readonly<{
  original: OriginalBinding;
  requestOperationId: number;
}>;

const ttlMs = 60_000;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** Process-local only. No durable tickets and no asynchronous gap in take(). */
export function createTransferTickets(now = () => performance.now()) {
  const pending = new Map<string, {
    claim: TransferClaim;
    deadline: number;
    expires: number;
  }>();
  const active = new Set<number>();
  let sweep: ReturnType<typeof setTimeout> | undefined;

  function expire() {
    const time = now(), wallTime = Date.now();
    for (const [key, item] of pending) {
      if (item.deadline <= time || item.expires <= wallTime) pending.delete(key);
    }
  }

  function scheduleSweep() {
    if (!sweep && pending.size) {
      sweep = setTimeout(() => {
        sweep = undefined;
        expire();
        scheduleSweep();
      }, ttlMs);
      sweep.unref();
    }
  }

  function issue(claim: TransferClaim) {
    expire();
    if (pending.size >= 512) return null;
    let count = 0;
    for (const item of pending.values()) {
      if (item.claim.tokenId === claim.tokenId && ++count >= 4) return null;
    }
    const ticket = randomBytes(32).toString("base64url");
    const key = digest(ticket);
    const expires = Date.now() + ttlMs;
    pending.set(key, { claim, deadline: now() + ttlMs, expires });
    scheduleSweep();
    return { ticket, expiresAt: new Date(expires).toISOString(), revoke: () => pending.delete(key) };
  }

  function take(ticket: string, owner: Owner) {
    const key = digest(ticket);
    const item = pending.get(key);
    if (!item) return null;
    if (item.deadline <= now() || item.expires <= Date.now()) {
      pending.delete(key);
      return null;
    }
    if (item.claim.userId !== owner.userId || item.claim.tokenId !== owner.tokenId) return null;
    pending.delete(key);
    return item.claim;
  }

  // Keep the slot through file I/O and the HTTP response, even if the ticket expires.
  function acquire(userId: number) {
    if (active.size >= 2 || active.has(userId)) return null;
    active.add(userId);
    let released = false;
    return () => {
      if (!released) active.delete(userId);
      released = true;
    };
  }

  return { issue, take, acquire };
}
