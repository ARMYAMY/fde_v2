import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser } from "../support/projectBrowser";

const order = ["工作台", "知识包生成", "客户", "项目", "知识库", "合同", "报价", "系统设置"];
async function choose(page: Page, name: string) {
  if ((page.viewportSize()?.width ?? 1440) < 1024) await page.getByRole("button", { name: "打开侧边栏", exact: true }).click();
  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name, exact: true }).click();
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:4197" ? route.continue() : route.abort());
});

for (const width of [1440, 1024, 390, 375]) {
  test("consolidated workspace and knowledge navigation remain usable at " + width + "px", async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 });
    const consoleErrors: string[] = [];
    page.on("pageerror", error => consoleErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    await loginProjectUser(page);
    const nav = page.getByRole("navigation", { name: "主导航" });
    await expect(nav.getByRole("button")).toHaveText(order);
    await choose(page, "工作台");
    await expect(page.getByRole("tab", { name: "个人视图", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: "我的工作台", exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "正在加载项目" })).toHaveCount(0);
    await noOverflow(page);
    await info.attach("workbench-" + width, { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
    if (width === 1440) {
      await page.getByRole("tab", { name: "团队视图", exact: true }).click();
      await expect(page.getByRole("heading", { name: "团队工作台", exact: true })).toBeVisible();
      const kinds = page.getByRole("group", { name: "团队看板类型" });
      await expect(kinds.getByRole("button", { name: "项目", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("link").filter({ hasText: "远程测试项目" })).toBeVisible();
      await info.attach("team-workbench", { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
      await kinds.getByRole("button", { name: "商机", exact: true }).click();
      await expect(kinds.getByRole("button", { name: "商机", exact: true })).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("tab", { name: "个人视图", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("tab", { name: "团队视图", exact: true })).toHaveAttribute("aria-selected", "true");
    }
    await page.getByRole("tab", { name: "我的任务", exact: true }).click();
    await expect(page).toHaveURL(/#\/dashboard\/tasks$/);
    await expect(page.getByRole("heading", { name: "我的任务", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("tab", { name: "我的任务", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "周报", exact: true }).click();
    await expect(page).toHaveURL(/#\/dashboard\/report$/);
    await page.goBack();
    await expect(page.getByRole("tab", { name: "我的任务", exact: true })).toHaveAttribute("aria-selected", "true");
    await choose(page, "知识库");
    await expect(page.getByRole("heading", { name: "知识库", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "FAQ", exact: true }).click();
    await expect(page.getByRole("heading", { name: "FAQ中心", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "知识库", exact: true })).toHaveAttribute("aria-current", "page");
    await noOverflow(page);
    await info.attach("knowledge-" + width, { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
    await page.getByRole("tab", { name: "话术", exact: true }).click();
    await expect(page.getByRole("heading", { name: "话术库", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "场景机会", exact: true }).click();
    await expect(page.getByRole("heading", { name: "场景机会库", exact: true })).toBeVisible();
    await page.goto("/#/faq?customerId=7&filter=high");
    await expect(page).toHaveURL(/#\/library\/faq\?customerId=7&filter=high$/);
    await page.reload();
    await expect(page.getByRole("tab", { name: "FAQ", exact: true })).toHaveAttribute("aria-selected", "true");
    await choose(page, "系统设置");
    await expect(page.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "用户管理", exact: true })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "AI 中台", exact: true })).toHaveCount(0);
    // #154: ordinary accounts have only personal settings. Check old bookmarks too.
    await expect(page.getByRole("tablist", { name: "系统设置内容" }).getByRole("tab")).toHaveText(["个人设置"]);
    for (const path of ["system-settings/tools", "icons", "system-settings/models", "staff"]) {
      await page.goto("/#/" + path);
      await expect(page).toHaveURL(/#\/dashboard$/);
    }
    await expect(page.getByRole("link", { name: /人员资源库/ })).toHaveCount(0);
    await page.goto("/#/system-settings/ai?tab=settings");
    await expect(page).toHaveURL(/#\/dashboard$/);
    await noOverflow(page);
    expect(consoleErrors).toEqual([]);
  });
}
test("administrator tools stay reachable without adding sidebar entries", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("button")).toHaveText(order);
  await choose(page, "系统设置");
  await expect(page.getByRole("tab", { name: "用户管理", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "AI 中台", exact: true })).toBeVisible();
  await page.goto("/#/ai-middle?tab=settings");
  await expect(page).toHaveURL(/#\/system-settings\/ai\?tab=settings$/);
  await expect(page.getByRole("tab", { name: "AI 中台", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "工具", exact: true }).click();
  await expect(page.getByRole("link", { name: /人员资源库/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /图标库/ })).toBeVisible();
});
