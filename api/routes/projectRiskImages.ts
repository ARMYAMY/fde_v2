import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { TRPCError } from "@trpc/server";
import { RiskImagesScope, RiskImageOperation } from "../../contracts/projectRiskImages";
import { getSessionUserFromRequest } from "../context";
import { listRiskImages, riskImageOperation, readRiskImage, uploadRiskImage, deleteRiskImage,
  cleanupRiskImage, recoverRiskImage, abandonRiskImageUpload } from "../application/project/riskImages";

export const projectRiskImages = new Hono();
projectRiskImages.use("*", bodyLimit({ maxSize: 11 * 1024 * 1024 }));
projectRiskImages.use("*", async (c, next) => {
  c.header("cache-control", "private, no-store");
  const origin = c.req.header("origin");
  // TLS may terminate at the trusted reverse proxy; compare host/port and browser site context.
  if (c.req.method !== "GET" && ((origin && new URL(origin).host !== new URL(c.req.url).host) ||
      c.req.header("sec-fetch-site") === "cross-site"))
    return c.json({ error: "不允许跨站图片操作" }, 403);
  if (!(await getSessionUserFromRequest(c.req.raw))) return c.json({ error: "请先登录" }, 401);
  await next();
});
projectRiskImages.onError((error, c) => {
  const code = error instanceof TRPCError ? error.code : "BAD_REQUEST";
  const status = code === "NOT_FOUND" ? 404 : code === "FORBIDDEN" ? 403 : code === "CONFLICT" ? 409 : 400;
  return c.json({ error: error.message || "图片操作失败" }, status);
});
projectRiskImages.get("/:projectId/:riskId", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  return c.json(listRiskImages(user, RiskImagesScope.parse(c.req.param())));
});
projectRiskImages.post("/:projectId/:riskId/uploads", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  const form = await c.req.formData();
  const input = RiskImageOperation.parse({ ...c.req.param(), key: form.get("key") });
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "请选择图片文件" }, 400);
  return c.json(await uploadRiskImage(user, input, file));
});
projectRiskImages.get("/:projectId/:riskId/operations/:key", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  return c.json(riskImageOperation(user, RiskImageOperation.parse(c.req.param())));
});
projectRiskImages.post("/:projectId/:riskId/operations/:key/recover", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  return c.json(await recoverRiskImage(user, RiskImageOperation.parse(c.req.param())));
});
projectRiskImages.post("/:projectId/:riskId/operations/:key/cleanup", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  return c.json(await cleanupRiskImage(user, RiskImageOperation.parse(c.req.param())));
});
projectRiskImages.post("/:projectId/:riskId/operations/:key/abandon", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  return c.json(await abandonRiskImageUpload(user, RiskImageOperation.parse(c.req.param())));
});
projectRiskImages.delete("/:projectId/:riskId/images/:key", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  return c.json(await deleteRiskImage(user, RiskImageOperation.parse(c.req.param())));
});
projectRiskImages.get("/:projectId/:riskId/images/:key", async c => {
  const user = (await getSessionUserFromRequest(c.req.raw))!;
  const image = await readRiskImage(user, RiskImageOperation.parse(c.req.param()));
  return new Response(image.bytes, { headers: {
    "content-type": image.mimeType, "content-length": String(image.size),
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(image.name)}`,
    "cache-control": "private, no-store", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  } });
});
