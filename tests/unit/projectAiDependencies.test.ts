import { describe, expect, it } from "vitest";
import { missingSuggestionDependencies } from "@contracts/projectAiDependencies";
describe("AI review dependency diagnostics", () => {
  it("detects a requirement removed by evidence validation without changing its task", () => {
    const task = { type: "action_item", candidateKey: "task-1", phaseCandidateKey: "phase-1", requirementCandidateKeys: ["req-missing"], dependsOnKeys: ["phase-1"] };
    const snapshot = JSON.stringify(task);
    expect(missingSuggestionDependencies(task, [task, { type: "plan_phase", candidateKey: "phase-1" }])).toEqual(["req-missing"]);
    expect(JSON.stringify(task)).toBe(snapshot);
  });
  it("rejects ambiguous keys, self-links and a phase mislabeled as a requirement", () => {
    expect(missingSuggestionDependencies({ type: "action_item", candidateKey: "task", dependsOnKeys: ["task"], requirementCandidateKeys: ["req"] }, [{ type: "action_item", candidateKey: "task" }, { type: "plan_phase", candidateKey: "req" }])).toEqual(["task", "req"]);
    expect(missingSuggestionDependencies({ type: "action_item", dependsOnKeys: ["duplicate"] }, [{ type: "requirement", candidateKey: "duplicate" }, { type: "requirement", candidateKey: "duplicate" }])).toEqual(["duplicate"]);
  });
  it("accepts a complete typed batch and an explicit manual association", () => {
    expect(missingSuggestionDependencies({ type: "action_item", phaseCandidateKey: "phase", requirementCandidateKeys: ["req"] }, [{ type: "plan_phase", candidateKey: "phase" }, { type: "requirement", candidateKey: "req" }])).toEqual([]);
    expect(missingSuggestionDependencies({ type: "action_item", dependsOnKeys: [], requirementCandidateKeys: [] }, [])).toEqual([]);
  });
});
