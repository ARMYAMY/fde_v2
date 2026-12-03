import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { TRPCError } from "@trpc/server";
import {
  ArchitectureProjectSchema,
  ArchitectureUploadSchema,
} from "../../contracts/projectArchitecture";
import { getSessionUserFromRequest } from "../context";
import {
  architectureImage,
  stageArchitectureImage,
} from "../application/project/architecture";

export const projectArchitecture = new Hono();
projectArchitecture.use("*", bodyLimit({ maxSize: 11 * 1024 * 1024 }));
function errorResponse(error: unknown) {
  const code = error instanceof TRPCError ? error.code : "BAD_REQUEST";
  const status =
    code === "NOT_FOUND"
      ? 404
      : code === "FORBIDDEN"
        ? 403
        : code === "CONFLICT"
          ? 409
          : 400;
  return {
    status,
    error: error instanceof Error ? error.message : "架构图片操作失败",
  };
}
projectArchitecture.post("/:projectId/uploads", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  try {
    const form = await c.req.formData();
    const input = ArchitectureUploadSchema.parse({
      projectId: Number(c.req.param("projectId")),
      key: form.get("key"),
      draftId: form.get("draftId"),
    });
    const file = form.get("file");
    if (!(file instanceof File))
      return c.json({ error: "请选择图片文件" }, 400);
    const picture = await stageArchitectureImage(
      { id: user.id, role: user.role },
      input,
      file
    );
    return c.json(picture);
  } catch (error) {
    const result = errorResponse(error);
    return c.json({ error: result.error }, result.status as 400);
  }
});
projectArchitecture.get("/:projectId/images/:key", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  try {
    const input = ArchitectureProjectSchema.extend({
      key: ArchitectureUploadSchema.shape.key,
    }).parse({
      projectId: Number(c.req.param("projectId")),
      key: c.req.param("key"),
    });
    const image = await architectureImage(
      { id: user.id, role: user.role },
      input.projectId,
      input.key
    );
    return new Response(image.bytes, {
      headers: {
        "content-type": image.mimeType,
        "content-length": String(image.bytes.length),
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(image.name)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    const result = errorResponse(error);
    return c.json({ error: result.error }, result.status as 400);
  }
});
