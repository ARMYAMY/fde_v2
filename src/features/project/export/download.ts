import type { ProjectExportExecution } from "@contracts/projectExport";
import { trpcClient } from "@/providers/trpc";
import { collectProjectExport } from "@/components/project/fusion/exportProject";
import { downloadZip } from "./downloadZip";

export async function downloadProjectExport(
  input: ProjectExportExecution,
  signal: AbortSignal,
  userId: number
) {
  if (input.format === "zip") return downloadZip(input, signal);
  await trpcClient.projectExport.verify.mutate(input, { signal });
  signal.throwIfAborted();
  const result = await collectProjectExport({ ...input, signal, userId });
  signal.throwIfAborted();
  await trpcClient.projectExport.verify.mutate(input, { signal });
  return result;
}
