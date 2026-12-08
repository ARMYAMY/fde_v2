import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const { width, path, tab } of [
  { width: 1440, path: "/#/projects/1/sources?view=stage#materials", tab: "资料库" },
  { width: 390, path: "/#/projects/1/timeline", tab: "项目计划" },
]) {
  test(`knowledge pack returns to the original project tab at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await loginProjectUser(page);
    await page.goto(path);
    const selectedTab = page.getByRole("tab", { name: tab, exact: true, selected: true });
    await expect(selectedTab).toBeVisible();

    if (width === 390) {
      await page.getByRole("button", { name: "打开侧边栏", exact: true }).click();
    }
    await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "知识包生成", exact: true }).click();
    await expect(page).toHaveURL("/#/process-recording");
    await page.getByRole("link", { name: "返回项目详情", exact: true }).click();

    await expect(page).toHaveURL(path);
    await expect(selectedTab).toBeVisible();
  });
}

test("knowledge pack returns to the original customer detail", async ({ page }) => {
  await loginProjectUser(page);
  const id = Date.now();
  const name = `虚构导航客户-${id}`;
  await projectApi(page).customer.create.mutate({ slug: `fixture-knowledge-return-${id}`, name, data: {} });
  const path = `/#/customers/${encodeURIComponent(name)}`;
  await page.goto(path);
  const heading = page.getByRole("heading", { name, exact: true });
  await expect(heading).toBeVisible();

  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "知识包生成", exact: true }).click();
  await page.getByRole("link", { name: "返回客户详情", exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(heading).toBeVisible();
});

test("direct knowledge pack entry returns to the customer list", async ({ page }) => {
  await loginProjectUser(page);
  await page.goto("/#/process-recording");
  await page.getByRole("link", { name: "返回客户总览", exact: true }).click();
  await expect(page).toHaveURL("/#/customers");
  await expect(page.getByRole("heading", { name: "客户总览", exact: true })).toBeVisible();
});
