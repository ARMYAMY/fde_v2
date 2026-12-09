import { expect, it } from "vitest";
import {
  defaultRiskOwner,
  nextRiskCode,
} from "../../domain/project/riskEditing";

it("chooses current members, then the project owner, and never an unrelated administrator", () => {
  const members = [{ userId: 2 }, { userId: 3 }];
  expect(defaultRiskOwner(3, 2, members)).toBe(3);
  expect(defaultRiskOwner(1, 2, members)).toBe(2);
  expect(defaultRiskOwner(1, 4, members)).toBeNull();
  expect(defaultRiskOwner(1, 2, [])).toBeNull();
});

it("preserves numeric risk numbering across gaps and legacy malformed codes", () => {
  expect(nextRiskCode([])).toBe("RISK-001");
  expect(
    nextRiskCode([
      { code: "RISK-009" },
      { code: "RISK-003" },
      { code: "RISK-old" },
    ])
  ).toBe("RISK-010");
  expect(nextRiskCode([{ code: "RISK-999" }])).toBe("RISK-1000");
});
