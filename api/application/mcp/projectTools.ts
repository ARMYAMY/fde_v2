import { projectMcpTools } from "../project/projectMcpTools";
import { projectMcpDownloadTools } from "../project/mcp/libraryDownloadTools";
import type { McpTool } from "./tool";

// New project operations need explicit public registration, even for the same scope.
const enabledQueries = new Set(["list_projects", "get_project", "list_project_tasks"]);
export const projectTools: readonly McpTool[] = [
  ...projectMcpTools.filter(tool => tool.requiredScope === "project:read" && enabledQueries.has(tool.name)),
  ...projectMcpDownloadTools.filter(tool => tool.requiredScope === "project:read" && tool.name === "download_project_file"),
];
