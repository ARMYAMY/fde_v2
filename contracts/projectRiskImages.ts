import { z } from "zod";
import { architectureLimits } from "./projectArchitecture";

export const riskImageLimits = {
  fileBytes: architectureLimits.fileBytes,
  projectBytes: architectureLimits.projectBytes,
  perRisk: architectureLimits.perSection,
  pixels: 16_000_000,
  dimension: 8192,
  leaseMs: 5 * 60_000,
} as const;
export const RiskImagesScope = z.object({
  projectId: z.coerce.number().int().positive(),
  riskId: z.coerce.number().int().positive(),
});
export const RiskImageOperation = RiskImagesScope.extend({ key: z.string().uuid() });
export type RiskImageScope = z.infer<typeof RiskImagesScope>;
export type RiskImageInput = z.infer<typeof RiskImageOperation>;
export type ServerRiskImage = { key: string; name: string; size: number; mimeType: string };
export type RiskImageResult = { image: ServerRiskImage; sha256: string; state: "uploading" | "active" | "failed" | "deleted"; cleanupPending: boolean };
