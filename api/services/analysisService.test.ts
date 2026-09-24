import { describe, expect, it } from "vitest";
import { compareVisitOrder, type VisitOrderPoint } from "./analysisService";

function visit(
  id: number,
  visitAt: string | null,
  createdAt = "2026-01-01T00:00:00.000Z"
): VisitOrderPoint {
  return {
    id,
    visitAt: visitAt ? new Date(visitAt) : null,
    createdAt: new Date(createdAt),
  };
}

describe("visit business ordering", () => {
  it("uses visitAt rather than summary creation time", () => {
    const earlier = visit(9, "2026-09-01T08:00:00.000Z");
    const later = visit(1, "2026-09-02T08:00:00.000Z");
    expect(compareVisitOrder(later, earlier)).toBeGreaterThan(0);
    expect(compareVisitOrder(earlier, later)).toBeLessThan(0);
  });

  it("uses the record id as a deterministic tie-breaker", () => {
    const first = visit(10, "2026-09-01T08:00:00.000Z");
    const second = visit(11, "2026-09-01T08:00:00.000Z");
    expect(compareVisitOrder(second, first)).toBeGreaterThan(0);
  });

  it("falls back to createdAt when legacy visitAt is absent", () => {
    const earlier = visit(1, null, "2026-09-01T08:00:00.000Z");
    const later = visit(2, null, "2026-09-03T08:00:00.000Z");
    expect(compareVisitOrder(later, earlier)).toBeGreaterThan(0);
  });
});
