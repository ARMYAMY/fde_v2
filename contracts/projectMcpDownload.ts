import { z } from "zod";

export const downloadProjectFileInput = z.strictObject({
  projectId: z.int().positive().describe("资料所属项目 ID"),
  sourceDocumentId: z.int().positive().describe("资料列表返回的原件记录 ID"),
});

export const pickupProjectFileInput = z.strictObject({
  ticket: z.string().length(43).regex(/^[A-Za-z0-9_-]+$/),
});

export type DownloadInput = z.output<typeof downloadProjectFileInput>;
export type PickupInput = z.output<typeof pickupProjectFileInput>;

/** An application receipt, never a claim that a file has been saved. */
export type DownloadGrant = Readonly<DownloadInput & {
  status: "issued";
  version: number;
  fileName: string;
  fileSize: number;
  sha256: string;
  ticket: string;
  expiresAt: string;
}>;
