import { describe, expect, it, vi } from "vitest";
import { builtinCustomerData } from "../src/data/builtinCustomerData";
import projectSample from "../src/components/project/fusion/demo/sample-project.json";
import { normalizeRiskLevel } from "../src/lib/riskLevel";

vi.mock("../src/lib/senseaudio", () => ({ getStoredCustomers: () => [] }));

import { getAllCustomers, getAllFaq, getAllScenarios } from "../src/lib/customers";

describe("public demonstration data through customer normalization", () => {
  it("keeps every imported opportunity in an explicit or potential filter", () => {
    const scenarios = getAllScenarios();
    const count = Object.values(builtinCustomerData).reduce((total, customer) => total + customer.ai_opportunities.length, 0);
    expect(getAllCustomers()).toHaveLength(4);
    expect(scenarios).toHaveLength(count);
    const explicit = scenarios.filter(item => item.type === "explicit");
    const potential = scenarios.filter(item => item.type === "potential");
    expect(explicit.length).toBeGreaterThan(0);
    expect(potential.length).toBeGreaterThan(0);
    expect(explicit.length + potential.length).toBe(count);
  });

  it("keeps all FAQ entries in a recognized risk filter and count", () => {
    const entries = getAllFaq();
    const count = Object.values(builtinCustomerData).reduce((total, customer) => total + customer.faq.length, 0);
    expect(entries).toHaveLength(count);
    expect(entries.every(item => normalizeRiskLevel(item.risk) !== "unknown")).toBe(true);
    const counts = ["high", "medium", "low"].map(level => entries.filter(item => normalizeRiskLevel(item.risk) === level).length);
    expect(counts.reduce((total, count) => total + count, 0)).toBe(count);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it("keeps categorical fields separate from narrative text", () => {
    for (const customer of Object.values(builtinCustomerData)) {
      for (const pain of customer.business_pain_points) {
        expect(["high", "medium-high", "medium", "low-medium", "low"]).toContain(pain.urgency);
      }
    }
    expect(new Set(projectSample.risks.map(risk => risk.likelihood))).toEqual(new Set(["high", "medium", "low"]));
  });
});
