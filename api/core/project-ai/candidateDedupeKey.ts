import { createHash } from "node:crypto";
import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";
import { candidateDedupeMaterial } from "../../../domain/project-ai/candidateRules";

export function candidateDedupeKey(projectId: number, candidate: ProjectAiCandidate) {
  return createHash("sha256").update(candidateDedupeMaterial(projectId, candidate)).digest("hex");
}
