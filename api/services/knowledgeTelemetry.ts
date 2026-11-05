import { performance } from "node:perf_hooks";

/** Log operational timing only: never questions, identities, evidence or model text. */
export function measureKnowledgeRetrieval<T>(routeType: "sql" | "rag" | "hybrid", retrieve: () => T): T {
  const startedAt = performance.now();
  let outcome: "ok" | "error" = "error";
  try {
    const result = retrieve();
    outcome = "ok";
    return result;
  } finally {
    console.info("[knowledge.retrieval]", {
      routeType,
      durationMs: Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100),
      outcome,
    });
  }
}
