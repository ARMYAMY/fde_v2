// Stand in for the public allowlist only in the three pending query suites.
// Use the real project export, without appending or deduplicating definitions.
export { projectMcpTools as projectTools } from "../../api/application/project/projectMcpTools";

// Independent expectations also catch an accidental transfer or write tool.
export const projectQueryNames = [
  "list_projects", "get_project", "list_project_tasks",
  "list_my_tasks", "list_project_requirements", "list_project_risks",
  "list_project_plan", "get_project_gantt", "get_project_progress",
  "list_project_files", "get_project_file", "read_project_file",
];
