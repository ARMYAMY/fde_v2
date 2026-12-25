export const maxBytes: number;
export function validFileName(name: unknown): name is string;

type SavedFile = Readonly<{ fileName: string; fileSize: number; sha256: string }>;
export type SaveOptions = {
  directory: string;
  grant: SavedFile;
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>;
  signal: AbortSignal;
  onConflict: (
    conflict: { fileName: string; suggestedName: string },
    signal: AbortSignal,
  ) => Promise<"rename" | "cancel">;
};

export function saveOriginal(options: SaveOptions): Promise<SavedFile>;
