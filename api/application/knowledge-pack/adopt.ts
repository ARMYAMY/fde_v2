import { TRPCError } from "@trpc/server";
import { insertVisit } from "@db/repositories/knowledge-pack/visit";
import type { Adoption, PackInput } from "@contracts/knowledgePack";
import { selectionError } from "../../../domain/knowledge-pack/selection";
import { commitAdoption, projectOptions, type Actor } from "@db/repositories/knowledge-pack/adoption";
import { assertVisitAtNotFuture, requireAssignedOwner, type CustomerWriteTransaction } from "../../services/customerPolicy";
import { enqueueAnalysis } from "../../services/analysisWorker";
import { env } from "../../lib/env";
import { writeVisitFacts } from "./customerAdoption";
import { writeProjectSelection } from "./projectAdoption";

export function adopt(actor: Actor, input: Adoption) {
  const message = selectionError(input);
  if (message) throw new TRPCError({ code: "BAD_REQUEST", message });
  if (input.visit) assertVisitAtNotFuture(input.visit.visitAt);
  const result = commitAdoption(actor, input, env.visitAiAnalysisEnabled, writeProjectSelection, writeVisitFacts);
  if (!result.replay && result.analysisTaskId != null) enqueueAnalysis(result.analysisTaskId);
  return result;
}

export function availableProjects(actor: Actor) {
  return projectOptions(actor);
}

// The legacy route has already resolved the group under #338's immediate write lock.
export function saveLegacyVisitIn(tx: CustomerWriteTransaction, actor: Actor, input: PackInput, groupId: number | null) {
  requireAssignedOwner(tx, actor, groupId, input.name);
  return insertVisit(tx, actor, input, groupId, env.visitAiAnalysisEnabled);
}
