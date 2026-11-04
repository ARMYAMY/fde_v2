import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { domainOutbox } from "@db/schema";
import { getDb, type AppTransaction } from "../queries/connection";
import { claimOrYieldOnBusy } from "./sqliteContention";

export const OUTBOX_LOCK_TIMEOUT_MS = 5 * 60_000;

export function retryDelayMs(attempt: number) {
  return Math.min(15 * 60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
}

export function enqueueDomainEvent(
  tx: AppTransaction,
  event: {
    eventType: string;
    aggregateType: string;
    aggregateId: number;
    aggregateVersion: number;
    payload: Record<string, unknown>;
    uniqueKey?: string;
  }
) {
  const uniqueKey =
    event.uniqueKey ??
    `${event.aggregateType}:${event.aggregateId}:v${event.aggregateVersion}:${event.eventType}`;
  tx.insert(domainOutbox)
    .values({
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      aggregateVersion: event.aggregateVersion,
      uniqueKey,
      payloadJson: event.payload,
    })
    .onConflictDoNothing()
    .run();
  return uniqueKey;
}

export async function claimNextOutbox(eventTypes?: string[]) {
  const now = new Date();
  const runToken = randomUUID();
  return claimOrYieldOnBusy(() => getDb().transaction((tx) => {
    const filters = [eq(domainOutbox.status, "pending"), lte(domainOutbox.availableAt, now)];
    if (eventTypes?.length) filters.push(inArray(domainOutbox.eventType, eventTypes));
    const candidate = tx
      .select()
      .from(domainOutbox)
      .where(and(...filters))
      .orderBy(asc(domainOutbox.id))
      .limit(1)
      .get();
    if (!candidate) return null;
    const claimed = tx
      .update(domainOutbox)
      .set({
        status: "processing",
        runToken,
        lockedAt: now,
        attempts: sql`${domainOutbox.attempts} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(domainOutbox.id, candidate.id),
          eq(domainOutbox.status, "pending"),
          eq(domainOutbox.attempts, candidate.attempts)
        )
      )
      .run();
    return claimed.changes === 1
      ? { ...candidate, status: "processing" as const, runToken, attempts: candidate.attempts + 1 }
      : null;
  }));
}

export async function completeOutbox(outboxId: number, runToken: string) {
  const now = new Date();
  const result = await getDb()
    .update(domainOutbox)
    .set({
      status: "done",
      runToken: null,
      lockedAt: null,
      lastError: null,
      processedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(domainOutbox.id, outboxId),
        eq(domainOutbox.status, "processing"),
        eq(domainOutbox.runToken, runToken)
      )
    );
  return result.changes === 1;
}

export async function failOutbox(outboxId: number, runToken: string, error: unknown) {
  const current = await getDb()
    .select({ attempts: domainOutbox.attempts, maxAttempts: domainOutbox.maxAttempts })
    .from(domainOutbox)
    .where(
      and(
        eq(domainOutbox.id, outboxId),
        eq(domainOutbox.status, "processing"),
        eq(domainOutbox.runToken, runToken)
      )
    )
    .limit(1);
  if (!current[0]) return false;
  const exhausted = current[0].attempts >= current[0].maxAttempts;
  const now = new Date();
  const result = await getDb()
    .update(domainOutbox)
    .set({
      status: exhausted ? "failed" : "pending",
      runToken: null,
      lockedAt: null,
      lastError: String(error instanceof Error ? error.message : error).slice(0, 2000),
      availableAt: exhausted ? now : new Date(now.getTime() + retryDelayMs(current[0].attempts)),
      updatedAt: now,
    })
    .where(
      and(
        eq(domainOutbox.id, outboxId),
        eq(domainOutbox.status, "processing"),
        eq(domainOutbox.runToken, runToken)
      )
    );
  return result.changes === 1;
}

export async function recoverStaleOutbox(now = new Date()) {
  const cutoff = new Date(now.getTime() - OUTBOX_LOCK_TIMEOUT_MS);
  const stale = await getDb()
    .select({ id: domainOutbox.id, attempts: domainOutbox.attempts, maxAttempts: domainOutbox.maxAttempts, runToken: domainOutbox.runToken })
    .from(domainOutbox)
    .where(and(eq(domainOutbox.status, "processing"), lt(domainOutbox.lockedAt, cutoff)));
  let recovered = 0;
  let failed = 0;
  for (const item of stale) {
    const exhausted = item.attempts >= item.maxAttempts;
    const result = await getDb()
      .update(domainOutbox)
      .set({
        status: exhausted ? "failed" : "pending",
        runToken: null,
        lockedAt: null,
        lastError: "服务重启或执行超时，任务锁已回收",
        availableAt: now,
        updatedAt: now,
      })
      .where(and(
        eq(domainOutbox.id, item.id), eq(domainOutbox.status, "processing"),
        item.runToken === null ? isNull(domainOutbox.runToken) : eq(domainOutbox.runToken, item.runToken),
        eq(domainOutbox.attempts, item.attempts), eq(domainOutbox.maxAttempts, item.maxAttempts),
        lt(domainOutbox.lockedAt, cutoff),
      ))
      .run();
    if (result.changes === 1) {
      if (exhausted) failed++;
      else recovered++;
    }
  }
  return { recovered, failed };
}

export async function retryFailedOutbox(outboxId: number) {
  const result = await getDb()
    .update(domainOutbox)
    .set({
      status: "pending",
      attempts: 0,
      availableAt: new Date(),
      runToken: null,
      lockedAt: null,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(and(eq(domainOutbox.id, outboxId), eq(domainOutbox.status, "failed")));
  return result.changes === 1;
}
