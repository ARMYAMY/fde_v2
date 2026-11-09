import { z } from "zod";

export const EvidenceLocatorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pdf"),
    page: z.number().int().positive(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal("docx"),
    paragraph: z.number().int().positive(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal("spreadsheet"),
    sheet: z.string().min(1).max(200),
    range: z.string().min(1).max(100),
    // Older workbook extractions only recorded sheet and range.
    start: z.number().int().nonnegative().optional(),
    end: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("image"),
    block: z.number().int().nonnegative(),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  }),
  z.object({
    kind: z.literal("text"),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  }),
]);

const candidateBase = {
  sourceDocumentId: z.number().int().positive(),
  evidenceQuote: z.string().trim().min(1).max(4000),
  evidenceLocator: EvidenceLocatorSchema,
  operation: z
    .enum(["create", "update", "complete", "conflict", "possible_duplicate"])
    .optional(),
  targetEntityType: z.string().trim().max(50).nullable().optional(),
  targetEntityId: z.number().int().positive().nullable().optional(),
  candidateKey: z.string().trim().min(1).max(100).nullable().optional(),
  dependsOnKeys: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
};

export const ProjectProfileCandidateSchema = z.object({
  type: z.literal("project_profile"),
  version: z.literal(1),
  ...candidateBase,
  background: z.string().trim().max(5000).nullable(),
  objective: z.string().trim().max(5000).nullable(),
  scope: z.string().trim().max(5000).nullable(),
  currentSituation: z.string().trim().max(5000).nullable(),
});

export const RequirementCandidateSchema = z.object({
  type: z.literal("requirement"),
  version: z.literal(1),
  ...candidateBase,
  title: z.string().trim().min(1).max(200),
  customerStatement: z.string().trim().max(5000).nullable(),
  businessValue: z.string().trim().max(5000).nullable(),
  priority: z.enum(["high", "medium", "low"]),
});

export const DecisionCandidateSchema = z.object({
  type: z.literal("decision"),
  version: z.literal(1),
  ...candidateBase,
  title: z.string().trim().min(1).max(200),
  problem: z.string().trim().max(5000).nullable(),
  finalChoice: z.string().trim().max(5000).nullable(),
  rationale: z.string().trim().max(5000).nullable(),
  options: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        pros: z.string().trim().max(2000).nullable(),
        cons: z.string().trim().max(2000).nullable(),
        rejectionReason: z.string().trim().max(2000).nullable(),
      })
    )
    .max(20),
});

export const ActionCandidateSchema = z.object({
  type: z.literal("action_item"),
  version: z.literal(1),
  ...candidateBase,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullable(),
  suggestedOwnerName: z.string().trim().max(100).nullable(),
  phaseCandidateKey: z.string().trim().max(100).nullable().optional(),
  phaseId: z.number().int().positive().nullable().optional(),
  requirementCandidateKeys: z
    .array(z.string().trim().max(100))
    .max(50)
    .optional(),
  requirementIds: z.array(z.number().int().positive()).max(50).optional(),
  plannedStartDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  priority: z.enum(["high", "medium", "low"]),
  expectedOutcome: z.string().trim().max(5000).nullable().optional(),
  dependencyNote: z.string().trim().max(5000).nullable().optional(),
});

export const PlanPhaseCandidateSchema = z.object({
  type: z.literal("plan_phase"),
  version: z.literal(1),
  ...candidateBase,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullable(),
  plannedStartDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  plannedEndDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  expectedOutcome: z.string().trim().max(5000).nullable(),
});

export const ProgressUpdateCandidateSchema = z.object({
  type: z.literal("progress_update"),
  version: z.literal(1),
  ...candidateBase,
  title: z.string().trim().min(1).max(200),
  completedItems: z.string().trim().max(5000).nullable(),
  inProgressItems: z.string().trim().max(5000).nullable(),
  blockers: z.string().trim().max(5000).nullable(),
  nextSteps: z.string().trim().max(5000).nullable(),
  occurredAt: z.string().datetime().nullable(),
});

export const RiskCandidateSchema = z.object({
  type: z.literal("risk"),
  version: z.literal(1),
  ...candidateBase,
  description: z.string().trim().min(1).max(5000),
  impact: z.string().trim().max(5000).nullable(),
  likelihood: z.enum(["high", "medium", "low"]),
  mitigation: z.string().trim().max(5000).nullable(),
});

export const StakeholderCandidateSchema = z.object({
  type: z.literal("stakeholder"),
  version: z.literal(1),
  ...candidateBase,
  name: z.string().trim().min(1).max(100),
  title: z.string().trim().max(200).nullable(),
  projectRole: z.string().trim().max(200).nullable(),
  concerns: z.string().trim().max(5000).nullable(),
  influence: z.enum(["high", "medium", "low"]),
  attitude: z.enum(["supportive", "neutral", "opposed", "unknown"]),
});

export const DeliveryDraftCandidateSchema = z.object({
  type: z.literal("delivery_draft"),
  version: z.literal(1),
  ...candidateBase,
  versionNo: z.string().trim().min(1).max(50),
  name: z.string().trim().min(1).max(200),
  scope: z.string().trim().min(1).max(5000),
  plannedReleaseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  knownIssues: z.string().trim().max(5000).nullable(),
  requirementCandidateKeys: z
    .array(z.string().trim().min(1).max(100))
    .max(50)
    .optional(),
  requirementIds: z.array(z.number().int().positive()).max(50).optional(),
  artifacts: z
    .array(
      z.object({
        artifactType: z.enum([
          "demo",
          "document",
          "prompt",
          "repository",
          "deployment",
          "script",
          "other",
        ]),
        name: z.string().trim().min(1).max(200),
        externalUrl: z.string().url().max(2000).nullable(),
        description: z.string().trim().max(5000).nullable(),
      })
    )
    .max(50),
});

export const ProjectAiCandidateSchema = z.discriminatedUnion("type", [
  ProjectProfileCandidateSchema,
  RequirementCandidateSchema,
  DecisionCandidateSchema,
  ActionCandidateSchema,
  PlanPhaseCandidateSchema,
  ProgressUpdateCandidateSchema,
  RiskCandidateSchema,
  StakeholderCandidateSchema,
  DeliveryDraftCandidateSchema,
]);
export type ProjectAiCandidate = z.infer<typeof ProjectAiCandidateSchema>;

export const ProjectAiOutputSchema = z.object({
  candidates: z.array(ProjectAiCandidateSchema).max(200),
});

export const ProjectSummarySchema = z.object({
  objective: z.string().max(3000),
  currentProgress: z.array(z.string().max(1000)).max(20),
  confirmedRequirements: z.array(z.string().max(1000)).max(30),
  confirmedDecisions: z.array(z.string().max(1000)).max(30),
  currentTasks: z.array(z.string().max(1000)).max(30),
  risksAndBlockers: z.array(z.string().max(1000)).max(30),
  stakeholders: z.array(z.string().max(1000)).max(30),
  nextActions: z.array(z.string().max(1000)).max(20),
});
