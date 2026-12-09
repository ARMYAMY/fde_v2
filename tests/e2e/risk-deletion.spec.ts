import { createCanvas } from "@napi-rs/canvas";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function setup(page: Page) {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ name: "风险删除验收", customerGroupId: 1,
    ownerUserId: 2, businessType: "project" });
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: await version(),
    description: "待删除风险", ownerUserId: 2, mitigation: "已有应对" });
  const url = `/#/projects/${projectId}?tab=risks`;
  await page.goto(url);
  return { api, projectId, risk, url };
}

for (const width of [1440, 1024, 390, 375]) {
  test(`risk deletion confirmation, cancel and two-account empty state at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    const f = await setup(page);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    const remove = page.getByRole("button", { name: "删除风险 待删除风险", exact: true });
    await remove.click();
    const dialog = page.getByRole("dialog", { name: "删除风险", exact: true });
    await expect(dialog).toContainText(f.risk.code);
    await expect(dialog.getByRole("button", { name: "确认删除" })).toBeEnabled();
    await info.attach(`risk-delete-confirm-${width}`, { body: await dialog.screenshot({ type: "jpeg", quality: 60 }), contentType: "image/jpeg" });
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    expect((await f.api.projectRisk.list.query({ projectId: f.projectId }))[0].description).toBe("待删除风险");
    await remove.click();
    await dialog.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("article", { name: /风险卡片/ })).toHaveCount(0);
    await expect(page.locator(".fr-panel")).toContainText("未关闭 0 · 已关闭 0");
    await page.reload();
    await expect(page.getByRole("article", { name: /风险卡片/ })).toHaveCount(0);
    await expect(page.locator(".fr-panel")).toContainText("未关闭 0");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } });
    try {
      const second = await context.newPage();
      await loginProjectUser(second, "fixture-member");
      await second.goto(f.url);
      await expect(second.locator(".fr-panel")).toContainText("未关闭 0 · 已关闭 0");
      await expect(second.getByRole("article", { name: /风险卡片/ })).toHaveCount(0);
      expect((await projectApi(second).project.getOverview.query({ projectId: f.projectId })).counts.openRisks).toBe(0);
    } finally { await context.close(); }
    expect(errors).toEqual([]);
    await info.attach(`risk-delete-empty-${width}`, { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
  });
}

test("stale deletion confirmation requires review, then lost-response retry acknowledges only its original risk", async ({ page }) => {
  const f = await setup(page);
  await page.getByRole("button", { name: "删除风险 待删除风险", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "删除风险", exact: true });
  await expect(dialog.getByRole("button", { name: "确认删除" })).toBeEnabled();
  await f.api.projectRisk.update.mutate({ riskId: f.risk.id, expectedVersion: 0, description: "确认期间更新" });
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("alert")).toContainText("已变化");
  await dialog.getByRole("button", { name: "重新核对" }).click();
  await expect(dialog).toContainText("确认期间更新");
  let requests = 0;
  await page.route("**/api/trpc/projectRisk.delete*", async route => {
    requests++;
    if (requests === 1) { await route.fetch(); await route.abort("failed"); }
    else await route.continue();
  });
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("button", { name: "重试原删除" })).toBeEnabled();
  expect(await f.api.projectRisk.list.query({ projectId: f.projectId })).toEqual([]);
  await dialog.getByRole("button", { name: "重试原删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("article", { name: /风险卡片/ })).toHaveCount(0);
  expect(requests).toBe(2);
  await page.unroute("**/api/trpc/projectRisk.delete*");
});


test("risk edit, personnel, image, close/reopen and deletion compose in the real UI", async ({ page }) => {
  const f = await setup(page);
  const code = f.risk.code;
  await page.getByRole("button", { name: "风险内容 " + code, exact: true }).click();
  const description = page.getByRole("textbox", { name: "风险内容 " + code, exact: true });
  await description.fill("组合验证风险"); await description.press("Enter");
  await expect(page.getByRole("button", { name: "风险内容 " + code, exact: true })).toContainText("组合验证风险");
  await page.getByRole("button", { name: "编辑风险成员 " + code }).click();
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "保存人员", exact: true }).click();
  await expect(page.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
  const canvas = createCanvas(4, 4); canvas.getContext("2d").fillRect(0, 0, 4, 4);
  const png = canvas.toBuffer("image/png");
  await page.getByLabel(`添加风险图片 ${f.risk.id}`, { exact: true }).setInputFiles({ name: "combo.png", mimeType: "image/png", buffer: png });
  await expect(page.getByRole("button", { name: "放大 combo.png", exact: true })).toBeVisible();
  for (const status of ["closed", "open"]) {
    await page.getByRole("button", { name: "编辑风险状态 " + code }).click();
    await page.getByLabel("风险状态 " + code, { exact: true }).selectOption(status);
    await expect(page.getByRole("button", { name: "编辑风险状态 " + code })).toContainText(status === "closed" ? "已关闭" : "待处理");
  }
  await page.getByRole("button", { name: "删除风险 组合验证风险", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "删除风险", exact: true });
  await expect(dialog).toContainText("1 张图片");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("button", { name: "放大 combo.png", exact: true })).toBeVisible();
  expect((await f.api.projectRisk.people.query({ projectId: f.projectId })).risks[0].collaborators.length).toBe(1);
  await page.getByRole("button", { name: "删除风险 组合验证风险", exact: true }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("article", { name: /风险卡片/ })).toHaveCount(0);
  expect((await f.api.project.getOverview.query({ projectId: f.projectId })).counts.openRisks).toBe(0);
});
