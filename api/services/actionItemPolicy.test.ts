import { describe, expect, it } from "vitest";
import { canManageTask, taskOverdueDays } from "./actionItemPolicy";

describe("action item permissions", () => {
  const assigned = { assigneeUserId: 2, assignedBy: 3, createdBy: 4 };

  it("allows the assignee, assigner, creator and administrator", () => {
    expect(canManageTask({ id: 2, role: "user" }, assigned)).toBe(true);
    expect(canManageTask({ id: 3, role: "user" }, assigned)).toBe(true);
    expect(canManageTask({ id: 4, role: "user" }, assigned)).toBe(true);
    expect(canManageTask({ id: 99, role: "admin" }, assigned)).toBe(true);
  });

  it("blocks unrelated members after assignment and permits legacy unassigned tasks", () => {
    expect(canManageTask({ id: 9, role: "user" }, assigned)).toBe(false);
    expect(
      canManageTask(
        { id: 9, role: "user" },
        { assigneeUserId: null, assignedBy: null, createdBy: null }
      )
    ).toBe(true);
  });
});

describe("action item overdue calculation", () => {
  const now = new Date("2026-09-24T12:00:00+08:00").getTime();

  it("derives overdue only for active tasks", () => {
    expect(taskOverdueDays("2026-09-22", "open", now)).toBe(2);
    expect(taskOverdueDays("2026-09-22", "in_progress", now)).toBe(2);
    expect(taskOverdueDays("2026-09-22", "done", now)).toBeNull();
    expect(taskOverdueDays(null, "open", now)).toBeNull();
  });
});

