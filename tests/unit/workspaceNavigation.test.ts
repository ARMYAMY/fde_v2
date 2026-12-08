import { describe, expect, it } from "vitest";
import { workspaceActivePath, workspaceDestination } from "../../src/lib/workspaceNavigation";

describe("workspace bookmark compatibility", () => {
  it.each([
    ["/my-tasks", "/dashboard/tasks"],
    ["/weekly-report", "/dashboard/report"],
    ["/faq", "/library/faq"],
    ["/talk-tracks", "/library/talk-tracks"],
    ["/scenarios", "/library/scenarios"],
    ["/opportunities", "/library/scenarios"],
    ["/search", "/library/search"],
    ["/user-admin", "/system-settings/users"],
    ["/ai-middle", "/system-settings/ai"],
    ["/icons", "/system-settings/icons"],
  ])("keeps %s reachable in its canonical section", (from, to) => {
    expect(workspaceDestination(from, "?customerId=7&filter=high").pathname).toBe(to);
    expect(new URLSearchParams(workspaceDestination(from, "?customerId=7&filter=high").search).get("customerId")).toBe("7");
  });
  it("preserves repeated and encoded search values", () => {
    const destination = workspaceDestination("/search", "?q=%E9%9C%80%E6%B1%82&tag=a&tag=b");
    const query = new URLSearchParams(destination.search);
    expect(query.get("q")).toBe("需求");
    expect(query.getAll("tag")).toEqual(["a", "b"]);
  });
  it("preserves an explicitly selected AI settings tab", () => {
    expect(new URLSearchParams(workspaceDestination("/settings", "?tab=audit&origin=bookmark").search).get("tab")).toBe("audit");
    expect(new URLSearchParams(workspaceDestination("/ai-audit", "").search).get("tab")).toBe("audit");
    expect(new URLSearchParams(workspaceDestination("/quotes/agent", "").search).get("tab")).toBe("settings");
  });
  it("keeps staff detail in the settings navigation without changing the target", () => {
    expect(workspaceActivePath("/staff/42")).toBe("/system-settings");
    expect(workspaceDestination("/staff/42", "?from=directory").pathname).toBe("/staff/42");
    expect(workspaceActivePath("/staffing")).toBe("/staffing");
  });
  it("does not change existing customer or project paths", () => {
    expect(workspaceActivePath("/customers/42")).toBe("/customers/42");
    expect(workspaceDestination("/projects/42", "?tab=requirements")).toEqual({ pathname: "/projects/42", search: "?tab=requirements" });
  });
});
