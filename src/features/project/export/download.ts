import type { ProjectExportExecution } from "@contracts/projectExport";
import { downloadMarkdown } from "./downloadMarkdown";
import { trpcClient } from "@/providers/trpc";
import { collectProjectExport } from "@/components/project/fusion/exportProject";

// Keep existing downloads available until each format switches to its server producer.
export async function downloadProjectExport(
  input: ProjectExportExecution,
  signal: AbortSignal,
  userId: number
) {
  if (input.format === "md") return downloadMarkdown(input, signal);
  await trpcClient.projectExport.verify.mutate(input, { signal });
  signal.throwIfAborted();
  const result = await collectProjectExport({ ...input, signal, userId });
  signal.throwIfAborted();
  await trpcClient.projectExport.verify.mutate(input, { signal });
  return result;
}
