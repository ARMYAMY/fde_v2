import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { downloadProjectFileInput } from "@contracts/projectMcpDownload";
import type { SessionUser } from "../../../context";
import type { McpTool } from "../../mcp/tool";
import { requestLibraryDownload, type DownloadContext } from "./libraryTransfer";

// The shared registry and the project aggregator opt in separately. A legacy
// two-argument invocation cannot issue a ticket.
export const projectMcpDownloadTools = [{
  name: "download_project_file",
  description: "申请下载一份项目资料原件。仅返回短时取件凭证，实际保存由受信本地助手完成。",
  requiredScope: "project:read",
  inputSchema: { ...z.toJSONSchema(downloadProjectFileInput, { io: "input" }), type: "object" },
  async execute(user: Readonly<SessionUser>, args: Record<string, unknown>, ctx?: DownloadContext) {
    if (!ctx) throw new TRPCError({ code: "FORBIDDEN", message: "缺少受信下载上下文" });
    const parsed = downloadProjectFileInput.safeParse(args);
    if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "资料下载参数无效" });
    return requestLibraryDownload(user, parsed.data, ctx);
  },
}] as const satisfies readonly McpTool[];
