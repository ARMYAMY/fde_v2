import { TRPCError } from "@trpc/server";
import type { Adoption } from "@contracts/knowledgePack";
import { selectionError } from "../../../domain/knowledge-pack/selection";
import { commitAdoption, projectOptions, type Actor } from "@db/repositories/knowledge-pack/adoption";
import { assertVisitAtNotFuture } from "../../services/customerPolicy";
import { enqueueAnalysis } from "../../services/analysisWorker";
import { env } from "../../lib/env";

export function adopt(actor: Actor, input: Adoption) {
  const message = selectionError(input);
  if (message) throw new TRPCError({ code: "BAD_REQUEST", message });
  if (input.visit) assertVisitAtNotFuture(input.visit.visitAt);
  const result = commitAdoption(actor, input, env.visitAiAnalysisEnabled);
  if (!result.replay && result.analysisTaskId != null) enqueueAnalysis(result.analysisTaskId);
  return result;
}

import { saveVisit } from "@db/repositories/knowledge-pack/visit";
import type { PackInput } from "@contracts/knowledgePack";

export function saveLegacyVisit(actor: Actor, input: PackInput, groupId: number | null) {
  return saveVisit(actor, input, groupId, env.visitAiAnalysisEnabled);
}

export function availableProjects(actor: Actor) {
  return projectOptions(actor);
}
