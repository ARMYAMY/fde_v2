import { describe, expect, it } from "vitest";
import { canReadRawDataFor, canReviewVisitFor } from "./visitAccessPolicy";

describe("visit raw-data access", () => {
  const member = { id: 2, role: "user" };

  it("allows administrators, the creator and assigned group members", () => {
    expect(canReadRawDataFor({ id: 9, role: "admin" }, { creatorUserId: 1, assignedUserIds: [] })).toBe(true);
    expect(canReadRawDataFor(member, { creatorUserId: 2, assignedUserIds: [] })).toBe(true);
    expect(canReadRawDataFor(member, { creatorUserId: 1, assignedUserIds: [2] })).toBe(true);
  });

  it("denies unrelated approved members", () => {
    expect(canReadRawDataFor(member, { creatorUserId: 1, assignedUserIds: [3] })).toBe(false);
  });
});

describe("visit review access", () => {
  it("uses the project manager when assigned", () => {
    expect(
      canReviewVisitFor({ id: 2, role: "user" }, { creatorUserId: 2, projectManagerUserIds: [3] })
    ).toBe(false);
    expect(
      canReviewVisitFor({ id: 3, role: "user" }, { creatorUserId: 2, projectManagerUserIds: [3] })
    ).toBe(true);
  });

  it("falls back to the visit creator when no project manager exists", () => {
    expect(
      canReviewVisitFor({ id: 2, role: "user" }, { creatorUserId: 2, projectManagerUserIds: [] })
    ).toBe(true);
  });
});
