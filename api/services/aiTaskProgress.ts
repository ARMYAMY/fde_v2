import { AsyncLocalStorage } from "node:async_hooks";
export type AiTaskProgressEvent =
  | { type: "firstToken" }
  | { type: "text"; text: string; replace?: boolean }
  | { type: "snapshot"; result: unknown; stage: string };
const progress = new AsyncLocalStorage<(event: AiTaskProgressEvent) => void>();
export const withAiTaskProgress = <T>(receive: (event: AiTaskProgressEvent) => void, run: () => T): T => progress.run(receive, run);
export const reportAiFirstToken = () => progress.getStore()?.({ type: "firstToken" });
export const reportAiText = (text: string, replace = false) => progress.getStore()?.({ type: "text", text, replace });
export const reportAiSnapshot = (result: unknown, stage: string) => progress.getStore()?.({ type: "snapshot", result, stage });
