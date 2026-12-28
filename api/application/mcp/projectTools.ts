import { projectMcpTools } from "../project/projectMcpTools";
import { projectMcpDownloadTools } from "../project/mcp/libraryDownloadTools";
import type { McpTool } from "./tool";

// New project operations need explicit public registration, even for the same scope.
const enabledQueries = new Set([
  "list_projects", "get_project", "list_project_tasks",
  "list_my_tasks", "list_project_requirements", "list_project_risks",
  "list_project_plan", "get_project_gantt", "get_project_progress",
  "list_project_files", "get_project_file", "read_project_file",
]);
export const projectTools: readonly McpTool[] = [
  ...projectMcpTools.filter(tool => tool.requiredScope === "project:read" && enabledQueries.has(tool.name)),
  ...projectMcpDownloadTools.filter(tool => tool.requiredScope === "project:read" && tool.name === "download_project_file"),
];
