// Enabled only by the isolated development preview. Ordinary project IDs always use the server.
export const browserProjectId = 1210001;
export const browserSampleEnabled =
  import.meta.env.DEV && import.meta.env.VITE_PROJECT_BROWSER_SAMPLE === "1";
export function isBrowserProject(projectId: number) {
  return browserSampleEnabled && projectId === browserProjectId;
}
