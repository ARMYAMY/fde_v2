import { z } from "zod";
import { ProjectUpdateSchema } from "./project";
import { riskDescription, riskEditFields, riskLevel } from "./riskEditing";
import { riskStatusInput } from "./riskStatus";

// Only the knowledge-pack coordinator constructs this input, after resolving
// fixed candidates and authorizing their sources. No database or storage keys.
const id = z.number().int().positive();
const version = z.number().int().nonnegative();
const key = z.string().min(1).max(128).refine(v => v === v.trim() && !/\p{Cc}/u.test(v));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const projectSourceRef = z.object({ sourceId: key, version: id, digest }).strict();
const sources = z.array(projectSourceRef).min(1);
const decision = z.object({ candidateKey: key, sourceRefs: sources }).strict();
const create = decision.extend({ operation: z.literal("create") });
const update = decision.extend({
  operation: z.literal("update"), targetRef: z.object({ id }).strict(), expectedVersion: version,
});

const title = z.string().trim().min(1).max(200);
const text = z.string().trim().max(5000).nullable().optional();
const ownerUserId = id.nullable().optional();
const priority = z.enum(["high", "medium", "low"]);
const requirement = z.object({
  title, customerStatement: text, businessValue: text, priority: priority.optional(), ownerUserId,
}).strict();
const requirementRef = z.union([
  z.object({ id }).strict(), z.object({ candidateKey: key }).strict(),
]);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const task = z.object({
  title, description: text, priority: priority.optional(), ownerUserId,
  plannedStartDate: date, plannedEndDate: date,
  estimatedDays: z.number().int().min(0).max(999).nullable().optional(),
  expectedOutcome: text, dependencyNote: text, notes: text,
  duplicateTitleConfirmation: digest.optional(),
}).strict();
const risk = riskEditFields.strict();
const requirementKind = z.literal("requirement");
const taskKind = z.literal("task");
const riskKind = z.literal("risk");

export const originalSelection = decision.extend({
  kind: z.literal("source_document"), operation: z.literal("attach"),
  sourceRefs: z.tuple([projectSourceRef]), value: z.object({}).strict(),
});
export type OriginalSelection = z.infer<typeof originalSelection>;

const item = z.union([
  originalSelection,
  create.extend({ kind: requirementKind, value: requirement }),
  update.extend({ kind: requirementKind, value: requirement.partial().extend({
    changeReason: z.string().trim().min(1).max(1000).optional(),
  }) }),
  create.extend({ kind: taskKind, value: task.extend({ requirementRef }) }),
  update.extend({ kind: taskKind, value: task.partial().extend({ requirementRef: requirementRef.optional() }) }),
  create.extend({ kind: riskKind, value: risk.extend({ description: riskDescription, likelihood: riskLevel.optional() }) }),
  update.extend({ kind: riskKind, value: z.union([
    risk, riskStatusInput.pick({ status: true, note: true }).strict(),
  ]) }),
]);

const overview = ProjectUpdateSchema.pick({
  background: true, objective: true, scope: true, acceptance: true, currentSituation: true,
}).strict();
export const projectKnowledgeSchema = z.object({
  reviewId: key, requestId: key, customerGroupId: id,
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("existing"), id, version }).strict(),
    z.object({ kind: z.literal("new"), name: title }).strict(),
  ]),
  changes: overview,
  changeRefs: z.partialRecord(overview.keyof(), decision).optional(),
  sourceRefs: sources, items: z.array(item),
}).strict();

export type ProjectKnowledgeInput = z.infer<typeof projectKnowledgeSchema>;
export type KnowledgeItem = Exclude<ProjectKnowledgeInput["items"][number], OriginalSelection>;
export type OverviewField = keyof ProjectKnowledgeInput["changes"];
export type ProjectItemRef = {
  candidateKey: string;
  kind: KnowledgeItem["kind"] | "project" | "source_document";
  id: number;
  version: number;
  field?: OverviewField;
  requirementId?: number;
};
export type ProjectKnowledgeResult = {
  projectId: number;
  slug: null;
  version: number;
  memoryRevision: number;
  itemRefs: ProjectItemRef[];
};
