import { z } from "zod";
import type { VisitSummary } from "./visitAnalysis";
import type { VisitAnalysisCitation } from "./visitAnalysisHistory";
import type { VisitMaterialResultReference } from "./visitMaterialOrganization";

export const customerCommitmentArchiveInput = z.object({ groupId: z.number().int().positive() }).strict();
export const commitmentSourceInput = customerCommitmentArchiveInput.extend({
  itemId: z.number().int().positive(),
  candidateId: z.number().int().positive(),
});

export type CustomerCommitmentArchiveInput = z.infer<typeof customerCommitmentArchiveInput>;
export type CommitmentSourceInput = z.infer<typeof commitmentSourceInput>;
export type CommitmentArchiveFacts = { content: string; owner: string; dueDate: string | null };
export type CommitmentSourceUnavailableReason =
  | "forbidden" | "source_missing" | "fixed_result_missing" | "citation_unavailable";

export type CommitmentArchiveSource =
  | { candidateId: number; status: "unavailable"; reason: CommitmentSourceUnavailableReason }
  | {
    candidateId: number;
    status: "available";
    decision: "accepted";
    operation: string;
    reviewedBy: number | null;
    reviewedAt: Date | null;
    ref: VisitMaterialResultReference;
  };

export type CommitmentArchiveChange = {
  candidateId: number;
  decision: string;
  before: CommitmentArchiveFacts | null;
  after: CommitmentArchiveFacts | null;
  createdBy: number;
  createdAt: Date | null;
};

export type CustomerCommitmentArchive = {
  groupId: number;
  items: (CommitmentArchiveFacts & {
    id: number;
    version: number;
    status: string;
    priority: string;
    adoptedBy: number | null;
    adoptedAt: Date | null;
    sources: CommitmentArchiveSource[];
    changes: CommitmentArchiveChange[];
  })[];
  unverifiedCount: number;
  systemCount: number;
};

export type CommitmentSourceResult =
  | { candidateId: number; status: "unavailable"; reason: CommitmentSourceUnavailableReason }
  | {
    candidateId: number;
    status: "available";
    ref: VisitMaterialResultReference;
    analysisVersion: number;
    citation: VisitAnalysisCitation;
    material: { version: number; content: string; fileName: string | null; participants: string | null };
    generatedSummary: VisitSummary;
  };
