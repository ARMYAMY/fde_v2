import { describe, expect, it } from "vitest";
import { ProjectCreateSchema } from "@contracts/project";

describe("ProjectCreateSchema", () => {
  it("keeps project leadership separate from the owner's functional role", () => {
    const input = ProjectCreateSchema.parse({
      customerGroupId: 1,
      name: "试点项目",
      businessType: "project",
      ownerUserId: 1,
      ownerMemberRole: "fde",
      stageId: 6,
      accessLevel: "internal",
      riskLevel: "medium",
    });

    expect(input.ownerUserId).toBe(1);
    expect(input.ownerMemberRole).toBe("fde");
    expect(input.stageId).toBe(6);
  });

  it("does not accept owner as a functional role", () => {
    expect(() => ProjectCreateSchema.parse({
      customerGroupId: 1,
      name: "试点项目",
      ownerUserId: 1,
      ownerMemberRole: "owner",
    })).toThrow();
  });
});
