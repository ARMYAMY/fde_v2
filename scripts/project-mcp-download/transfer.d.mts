import type { DownloadInput } from "../../contracts/projectMcpDownload";
import type { SaveOptions, saveOriginal } from "./save.mjs";

type TransferCode =
  | "CONFIG" | "INPUT" | "AUTH" | "DENIED" | "CONFLICT" | "BUSY" | "REQUEST_FAILED"
  | "PROTOCOL" | "TIMEOUT" | "CANCELLED" | "TRANSFER" | "SAVE" | "CLEANUP";

export declare class TransferError extends Error {
  readonly code: TransferCode;
  constructor(code: TransferCode);
}

type TransferOptions = Pick<SaveOptions, "directory" | "onConflict"> & {
  origin: string;
  token: string;
  input: DownloadInput;
  signal?: AbortSignal;
};

export declare function parseDownloadInput(input: unknown): DownloadInput | null;

export declare function transferOriginal(
  options: TransferOptions,
  fetchImpl?: (url: string, request: RequestInit) => Promise<Response>
): ReturnType<typeof saveOriginal>;
