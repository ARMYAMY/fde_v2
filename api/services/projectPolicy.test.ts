import { describe, expect, it } from "vitest";
import { canEditProject, canManageProject, canReadProject } from "./projectPolicy";

const member = { role: "developer", canViewConfidential: 0 };
const actor = { id: 2, role: "user" };

describe("project access policy", () => {
  it("allows all approved actors to read internal projects", () => {
    expect(canReadProject(actor, { ownerUserId: 1, accessLevel: "internal" }, null)).toBe(true);
  });

  it("requires membership for restricted projects", () => {
    expect(canReadProject(actor, { ownerUserId: 1, accessLevel: "restricted" }, null)).toBe(false);
    expect(canReadProject(actor, { ownerUserId: 1, accessLevel: "restricted" }, member)).toBe(true);
  });

  it("requires explicit confidential access", () => {
    expect(canReadProject(actor, { ownerUserId: 1, accessLevel: "confidential" }, member)).toBe(false);
    expect(
      canReadProject(actor, { ownerUserId: 1, accessLevel: "confidential" }, {
        ...member,
        canViewConfidential: 1,
      })
    ).toBe(true);
  });

  it("keeps observers read-only and management owner/admin only", () => {
    expect(
      canEditProject(actor, { ownerUserId: 1, accessLevel: "restricted" }, {
        role: "observer",
        canViewConfidential: 1,
      })
    ).toBe(false);
    expect(canManageProject(actor, { ownerUserId: 1, accessLevel: "internal" })).toBe(false);
    expect(canManageProject({ id: 1, role: "user" }, { ownerUserId: 1, accessLevel: "internal" })).toBe(true);
  });
});

