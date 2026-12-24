import { describe, expect, it } from "vitest";
import { compareVisitsByDate, validDate } from "./visitOrder";

describe("customer visit date order", () => {
  it("keeps a later actual visit ahead of a subsequently registered old visit", () => {
    const recent = { id: 1, visitAt: new Date("2026-12-17T08:00:00Z"), createdAt: new Date("2026-12-17T09:00:00Z") };
    const backfill = { id: 2, visitAt: new Date("2026-12-01T08:00:00Z"), createdAt: new Date("2026-12-18T09:00:00Z") };
    expect([backfill, recent].sort(compareVisitsByDate)).toEqual([recent, backfill]);
  });

  it("orders same-day visits by actual time, then registration time, then descending id", () => {
    const morning = new Date("2026-12-17T08:00:00Z");
    const afternoon = new Date("2026-12-17T14:00:00Z");
    const visits = [
      { id: 5, visitAt: morning, createdAt: afternoon },
      { id: 2, visitAt: afternoon, createdAt: morning },
      { id: 3, visitAt: afternoon, createdAt: afternoon },
      { id: 4, visitAt: afternoon, createdAt: afternoon },
    ];
    expect(visits.sort(compareVisitsByDate).map(visit => visit.id)).toEqual([4, 3, 2, 5]);
  });

  it("places missing and invalid actual dates after valid visits and uses registration and id to order them", () => {
    const visits = [
      { id: 1, visitAt: new Date("2026-12-01T08:00:00Z"), createdAt: null },
      { id: 2, visitAt: null, createdAt: new Date("2026-12-17T08:00:00Z") },
      { id: 3, visitAt: new Date("invalid legacy date"), createdAt: new Date("2026-12-18T08:00:00Z") },
      { id: 4, createdAt: new Date("2026-12-18T08:00:00Z") },
    ];
    expect(visits.sort(compareVisitsByDate).map(visit => visit.id)).toEqual([1, 4, 3, 2]);
  });

  it("uses ids deterministically when both dates are missing or invalid", () => {
    const visits = [
      { id: 1, visitAt: null, createdAt: new Date(NaN) },
      { id: 3, visitAt: new Date(NaN), createdAt: null },
      { id: 2 },
    ];
    expect(visits.sort(compareVisitsByDate).map(visit => visit.id)).toEqual([3, 2, 1]);
    expect(compareVisitsByDate(visits[0], visits[0])).toBe(0);
    expect([].sort(compareVisitsByDate)).toEqual([]);
  });

  it("retains epoch and pre-epoch dates as valid times", () => {
    const visits = [
      { id: 3, visitAt: null },
      { id: 2, visitAt: new Date(-1000) },
      { id: 1, visitAt: new Date(0) },
    ];
    expect(visits.sort(compareVisitsByDate).map(visit => visit.id)).toEqual([1, 2, 3]);
  });

  it("returns only valid dates for display", () => {
    const epoch = new Date(0);
    expect(validDate(epoch)).toBe(epoch);
    expect(validDate(new Date(NaN))).toBeNull();
    expect(validDate(new Date("invalid legacy date"))).toBeNull();
    expect(validDate(null)).toBeNull();
    expect(validDate(undefined)).toBeNull();
  });
});
