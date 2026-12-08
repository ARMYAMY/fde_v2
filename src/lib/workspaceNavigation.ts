/** Canonical workspace sections; aliases keep bookmarks and query strings usable. */
export const legacyWorkspacePaths: Record<string, string> = {
  "/my-tasks": "/dashboard/tasks",
  "/weekly-report": "/dashboard/report",
  "/search": "/library/search",
  "/faq": "/library/faq",
  "/talk-tracks": "/library/talk-tracks",
  "/scenarios": "/library/scenarios",
  "/opportunities": "/library/scenarios",
  "/user-admin": "/system-settings/users",
  "/ai-middle": "/system-settings/ai",
  "/ai-audit": "/system-settings/ai",
  "/settings": "/system-settings/ai",
  "/quotes/agent": "/system-settings/ai",
  "/icons": "/system-settings/icons",
};

export function workspaceDestination(pathname: string, search: string) {
  const params = new URLSearchParams(search);
  if (["/settings", "/quotes/agent", "/ai-audit"].includes(pathname) && !params.has("tab"))
    params.set("tab", pathname === "/ai-audit" ? "audit" : "settings");
  const query = params.toString();
  return { pathname: legacyWorkspacePaths[pathname] ?? pathname, search: query ? "?" + query : "" };
}

export function workspaceActivePath(pathname: string) {
  const path = legacyWorkspacePaths[pathname] ?? pathname;
  if (path === "/staff" || path.startsWith("/staff/")) return "/system-settings";
  return path;
}
