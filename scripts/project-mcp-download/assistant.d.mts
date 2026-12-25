import type { transferOriginal } from "./transfer.mjs";

export function createAssistant(
  config: { origin: string; token: string; directory?: string },
  send: (message: Record<string, unknown>) => void,
  transfer?: typeof transferOriginal
): { receive(message: unknown): Promise<void>; close(): void };
