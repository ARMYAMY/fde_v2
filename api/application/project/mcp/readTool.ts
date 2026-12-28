import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { ProjectActor } from "../../../../domain/project/access";
import { assertProjectSpaceEnabled } from "../../../services/featureFlags";
import type { McpTool } from "../../mcp/tool";

export function projectReadTool<Input>(
  name: string,
  description: string,
  schema: z.ZodType<Input>,
  read: (actor: ProjectActor, input: Input) => unknown
): McpTool {
  return {
    name, description,
    requiredScope: "project:read",
    inputSchema: { ...z.toJSONSchema(schema, { io: "input" }), type: "object" },
    async execute(user, args) {
      assertProjectSpaceEnabled();
      const parsed = schema.safeParse(args);
      if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "项目查询参数无效" });
      return read({ id: user.id, role: user.role }, parsed.data);
    },
  };
}

export function requireVisible<T>(value: T | null): T {
  if (value === null) throw new TRPCError({ code: "FORBIDDEN", message: "项目不可访问" });
  return value;
}
