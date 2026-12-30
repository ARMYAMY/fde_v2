import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getProjectInput } from "@contracts/projectMcp";
import type { ProjectActor } from "../../../../domain/project/access";
import { assertProjectSpaceEnabled } from "../../../services/featureFlags";
import type { McpTool } from "../../mcp/tool";

export const projectWriteFields = {
  projectId: getProjectInput.shape.projectId,
  operationId: z.string().uuid().toLowerCase()
    .describe("本次写入的 UUID。重试时原样保留操作编号、版本和参数，新的操作使用新编号。"),
} as const;

type WriteInput = { projectId: number; operationId: string };

// The public dispatcher owns token checks and per-call audit IDs. The use case
// owns authorization, version checks and durable replay of the business UUID.
export function projectWriteTool<Input extends WriteInput>(
  name: string,
  description: string,
  schema: z.ZodType<Input>,
  write: (actor: ProjectActor, input: Input) => unknown
): McpTool {
  const inputSchema = z.toJSONSchema(schema, { io: "input" });
  if (inputSchema.additionalProperties !== false)
    throw new Error("项目写入工具必须使用严格的对象参数");
  return {
    name, description,
    requiredScope: "project:write",
    inputSchema: { ...inputSchema, type: "object" },
    async execute(user, args) {
      assertProjectSpaceEnabled();
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        throw new TRPCError({ code: "BAD_REQUEST", message: "项目写入参数无效" });
      const { projectId, operationId } = parsed.data;
      const result = await write({ id: user.id, role: user.role }, parsed.data);
      if (
        !result || typeof result !== "object" || Array.isArray(result) ||
        ("ok" in result && result.ok !== true) || ("success" in result && result.success !== true)
      )
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "未取得保存结果，请先核对原操作" });
      return { ok: true, projectId, operationId, result };
    },
  };
}
