import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import type { GitHubSyncEvent } from "../../../api/integrations/github";
import {
  deliveryVersions,
  externalEvents,
  githubEventLinks,
  integrationSyncState,
  projectPlanItems,
  projectRepositories,
  requirements,
} from "../../schema";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import { activeLibraryRepository } from "./libraryRepositoryScope";

type LinkTarget = "requirement" | "task" | "delivery_version";
export type GithubEventLink = {
  externalEventId: number;
  targetId: number;
  targetType: LinkTarget;
  relationType: "implements" | "delivers" | "references";
};

function operations(tx: AppTransaction) {
  const bindings = projectRepositories;
  const visible = activeLibraryRepository(
    bindings.projectId,
    sql`('github:' || ${bindings.id})`
  );
  const state = integrationSyncState;
  return {
    access: createRiskAccessReader(tx),
    binding: (id: number) =>
      tx
        .select()
        .from(bindings)
        .where(and(eq(bindings.id, id), visible))
        .get(),
    list(projectId: number) {
      return tx
        .select({ binding: bindings, syncState: state })
        .from(bindings)
        .leftJoin(state, eq(bindings.id, state.repositoryId))
        .where(and(eq(bindings.projectId, projectId), visible))
        .orderBy(desc(bindings.id))
        .all()
        .map(({ binding, syncState }) => ({ ...binding, syncState }));
    },
    unmatched(projectId: number, limit: number, repositoryId?: number) {
      const events = externalEvents;
      return tx
        .select()
        .from(events)
        .where(
          and(
            eq(events.projectId, projectId),
            eq(events.linkStatus, "unmatched"),
            repositoryId === undefined
              ? undefined
              : eq(events.repositoryId, repositoryId),
            activeLibraryRepository(
              events.projectId,
              sql`('github:' || ${events.repositoryId})`
            )
          )
        )
        .orderBy(desc(events.occurredAt), desc(events.id))
        .limit(limit)
        .all();
    },
    event: (id: number) =>
      tx.select().from(externalEvents).where(eq(externalEvents.id, id)).get(),
    hasTarget(projectId: number, type: LinkTarget, id: number) {
      const table =
        type === "requirement"
          ? requirements
          : type === "task"
            ? projectPlanItems
            : deliveryVersions;
      return !!tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.id, id), eq(table.projectId, projectId)))
        .get();
    },
    linkEvent(projectId: number, input: GithubEventLink, actorId: number) {
      tx.insert(githubEventLinks)
        .values({ ...input, projectId, createdBy: actorId })
        .onConflictDoNothing()
        .run();
      tx.update(externalEvents)
        .set({ linkStatus: "matched" })
        .where(eq(externalEvents.id, input.externalEventId))
        .run();
    },
    archive(id: number) {
      tx.update(bindings)
        .set({
          status: "archived",
          version: sql`${bindings.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(bindings.id, id))
        .run();
      tx.update(state)
        .set({ status: "idle", version: sql`${state.version} + 1` })
        .where(and(eq(state.repositoryId, id), eq(state.status, "running")))
        .run();
    },
    lease: (id: number) =>
      tx.select().from(state).where(eq(state.repositoryId, id)).get(),
    claim(id: number) {
      return tx
        .update(state)
        .set({
          status: "running",
          lastError: null,
          lastStartedAt: new Date(),
          version: sql`${state.version} + 1`,
        })
        .where(
          and(eq(state.repositoryId, id), sql`${state.status} <> 'running'`)
        )
        .returning()
        .get();
    },
    finish(
      projectId: number,
      id: number,
      events: GitHubSyncEvent[],
      completedAt: Date
    ) {
      for (const event of events) {
        const fields = {
          title: event.title,
          url: event.url,
          author: event.author,
          sha: event.sha,
          payloadJson: event.payload,
        };
        tx.insert(externalEvents)
          .values({
            ...fields,
            projectId,
            repositoryId: id,
            externalId: event.externalId,
            eventType: event.eventType,
            occurredAt: event.occurredAt,
          })
          .onConflictDoUpdate({
            target: [externalEvents.repositoryId, externalEvents.externalId],
            set: {
              ...fields,
              ...(event.eventType === "tag"
                ? {}
                : { occurredAt: event.occurredAt }),
            },
          })
          .run();
      }
      tx.update(bindings)
        .set({
          lastSyncedAt: completedAt,
          lastError: null,
          version: sql`${bindings.version}+1`,
          updatedAt: completedAt,
        })
        .where(eq(bindings.id, id))
        .run();
      tx.update(state)
        .set({
          status: "idle",
          lastError: null,
          lastCompletedAt: completedAt,
          cursor: completedAt.toISOString(),
          version: sql`${state.version}+1`,
        })
        .where(eq(state.repositoryId, id))
        .run();
    },
    fail(id: number, message: string) {
      tx.update(state)
        .set({
          status: "failed",
          lastError: message,
          version: sql`${state.version}+1`,
        })
        .where(eq(state.repositoryId, id))
        .run();
      tx.update(bindings)
        .set({ lastError: message, updatedAt: new Date() })
        .where(eq(bindings.id, id))
        .run();
    },
    record: (input: Parameters<typeof writeMemoryChange>[1]) =>
      writeMemoryChange(tx, input),
  };
}

export type GithubSyncStore = ReturnType<typeof operations>;
export function githubSyncTransaction<T>(
  write: boolean,
  work: (store: GithubSyncStore) => T
) {
  return getDb().transaction(tx => work(operations(tx)), {
    behavior: write ? "immediate" : "deferred",
  });
}
