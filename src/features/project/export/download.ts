import type { ProjectExportExecution } from "@contracts/projectExport";
import { downloadMarkdown } from "./downloadMarkdown";
import { downloadZip } from "./downloadZip";

export async function downloadProjectExport(
  input: ProjectExportExecution,
  signal: AbortSignal,
  userId: number
) {
  signal.throwIfAborted();
  if (JSON.parse(localStorage.getItem("ai_fde_user") || "null")?.id !== userId)
    throw Error("登录账号已切换，请重新打开项目");
  return input.format === "zip"
    ? downloadZip(input, signal)
    : downloadMarkdown(input, signal);
}
