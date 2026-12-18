import { Navigate, useLocation } from "react-router";
import { workspaceDestination } from "@/lib/workspaceNavigation";

export function LegacyWorkspaceRedirect() {
  const location = useLocation();
  return <Navigate replace to={{ ...workspaceDestination(location.pathname, location.search), hash: location.hash }} state={location.state} />;
}
