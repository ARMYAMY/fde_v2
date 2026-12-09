import { test, expect } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

const canvas = createCanvas(4, 4);
canvas.getContext("2d").fillRect(0, 0, 4, 4);
const png = canvas.toBuffer("image/png");
const file = (name: string) => ({ name, mimeType: "image/png", buffer: png });
for (const width of [1440, 390]) {
  test(`risk images upload, reconcile and share across accounts at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
      name: `风险图片验收-${width}`, businessType: "project" });
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: await version(),
      description: "合成风险图片验收", impact: "medium", likelihood: "medium", ownerUserId: 2 });
    const url = `/#/projects/${projectId}?tab=risks`;
    await page.goto(url);
    const component = page.getByLabel("服务端风险图片");
    await component.locator("input[type=file]").setInputFiles([file("first.png"), file("second.png")]);
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    await expect(component.getByRole("button", { name: "放大 second.png" })).toBeVisible();
    await component.getByRole("button", { name: "放大 first.png" }).click();
    await expect(page.getByRole("dialog", { name: "first.png" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } });
    try {
      const member = await second.newPage();
      await loginProjectUser(member, "fixture-member"); await member.goto(url);
      await expect(member.getByRole("button", { name: "放大 first.png" })).toBeVisible();
      await expect(member.getByLabel("服务端风险图片").locator("input[type=file]")).toHaveCount(0);
      expect(await member.getByRole("img", { name: "first.png", exact: true }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    } finally { await second.close(); }
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await component.getByRole("button", { name: "删除图片 first.png" }).click();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    await component.getByRole("button", { name: "删除图片 first.png" }).click();
    await page.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`risk-images-${width}`, { body: await component.screenshot({ type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
    // Failure simulations intentionally create network/HTTP console messages; assertions above cover the healthy UI.
    await page.route(`**/api/project-risk-images/${projectId}/${risk.id}/uploads`, async route => {
      if (route.request().postData()?.includes("lost.png")) { await route.fetch(); await route.abort("failed"); }
      else if (route.request().postData()?.includes("failed.png")) await route.fulfill({ status: 503, json: { error: "合成上传故障" } });
      else await route.continue();
    });
    await component.locator("input[type=file]").setInputFiles([file("lost.png"), file("failed.png")]);
    await expect(component.getByRole("button", { name: "放大 lost.png" })).toBeVisible();
    await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
    await page.unroute(`**/api/project-risk-images/${projectId}/${risk.id}/uploads`);
    await component.getByRole("button", { name: "重试上传" }).click();
    await expect(component.getByRole("button", { name: "放大 failed.png" })).toBeVisible();
    await page.route(`**/api/project-risk-images/${projectId}/${risk.id}/images/*`, async route => {
      if (route.request().method() === "DELETE") await route.fulfill({ status: 503, json: { error: "合成删除故障" } });
      else await route.continue();
    });
    await component.getByRole("button", { name: "删除图片 second.png" }).click();
    await page.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(component.getByText("合成删除故障")).toBeVisible();
    await expect(component.getByRole("button", { name: "放大 second.png" })).toBeVisible();
  });
}
