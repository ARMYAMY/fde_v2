import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { projectWriteFields, projectWriteTool } from "../../api/application/project/mcp/writeTool";
import { env } from "../../api/lib/env";

vi.mock("../../api/lib/env", () => ({ env: { featureProjectSpace: true } }));

const user = { id: 7, username: "fixture", displayName: null, role: "user" };
const schema = z.strictObject({
  ...projectWriteFields,
  expectedVersion: z.int().nonnegative(),
  title: z.string().trim().min(1),
});
const input = {
  projectId: 9, operationId: "45bfbde5-1316-4ff2-922c-7a47d4d81874",
  expectedVersion: 0, title: "合成标题",
};

describe("isolated project MCP write adapter", () => {
  it("publishes a strict write schema and forwards only the session actor and parsed fields", async () => {
    const result = { id: 12, version: 1 };
    const write = vi.fn(async () => result);
    const tool = projectWriteTool("fixture_write", "修改标题", schema, write);
    expect(tool.requiredScope).toBe("project:write");
    expect(tool.inputSchema).toMatchObject({
      type: "object", additionalProperties: false,
      required: expect.arrayContaining(Object.keys(input)),
    });
    const receipt = await tool.execute(user, {
      ...input, operationId: input.operationId.toUpperCase(), title: "  合成标题  ",
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({ id: 7, role: "user" }, input);
    expect(receipt).toEqual({ ok: true, projectId: 9, operationId: input.operationId, result });
  });

  it("rejects non-strict tool definitions and invalid or impersonated requests before writing", async () => {
    const write = vi.fn();
    expect(() => projectWriteTool("invalid", "", z.object(projectWriteFields), write)).toThrow();
    const tool = projectWriteTool("fixture_write", "", schema, write);
    for (const patch of [
      { projectId: 0 }, { operationId: undefined }, { operationId: "invalid" },
      { expectedVersion: -1 }, { title: " " }, { actorId: 8 }, { role: "admin" }, { extra: true },
    ]) {
      await expect(tool.execute(user, { ...input, ...patch })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(write).not.toHaveBeenCalled();
  });

  it("respects the project switch at execution time", async () => {
    const write = vi.fn();
    const tool = projectWriteTool("fixture_write", "", schema, write);
    const previous = env.featureProjectSpace;
    try {
      env.featureProjectSpace = false;
      await expect(tool.execute(user, input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(write).not.toHaveBeenCalled();
    } finally {
      env.featureProjectSpace = previous;
    }
  });

  it("does not cache, retry, or replace the original version after a conflict or loss of access", async () => {
    const conflict = new TRPCError({ code: "CONFLICT" });
    const denied = new TRPCError({ code: "FORBIDDEN" });
    const write = vi.fn().mockResolvedValueOnce({ version: 1 })
      .mockRejectedValueOnce(conflict).mockRejectedValueOnce(denied);
    const tool = projectWriteTool("fixture_write", "", schema, write);
    await tool.execute(user, input);
    await expect(tool.execute(user, input)).rejects.toBe(conflict);
    await expect(tool.execute(user, input)).rejects.toBe(denied);
    expect(write).toHaveBeenCalledTimes(3);
    for (const [, forwarded] of write.mock.calls) expect(forwarded).toEqual(input);
  });

  it("never acknowledges a missing or failed result", async () => {
    for (const result of [undefined, null, false, [], { ok: false }, { success: false }]) {
      const tool = projectWriteTool("fixture_write", "", schema, () => result);
      await expect(tool.execute(user, input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    }
  });
});
