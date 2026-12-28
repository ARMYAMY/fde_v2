import { expect, test } from "@playwright/test";
import { projectQueryNames } from "../support/projectMcpQueries";

for (const width of [390, 1440]) {
  test(`member PAT discovery and revocation without AI admin access (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/login");
    await page.getByPlaceholder("请输入登录用户名").fill("fixture-member");
    await page.getByPlaceholder("输入密码").fill("fixture-browser-password-123");
    await page.locator('form button[type="submit"]').click();
    await expect(page).not.toHaveURL(/#\/login$/);
    await page.goto("/#/system-settings/ai");
    await expect(page).toHaveURL(/#\/dashboard$/);
    await page.goto("/#/system-settings/personal");
    const summary = page.locator("summary").filter({ hasText: "Agent 接入" });
    await summary.click();
    await expect(page.getByLabel("项目编辑（预留）")).toBeDisabled();
    await expect(page.getByLabel("项目查询", { exact: true })).toBeChecked();
    const generate = page.getByRole("button", { name: "生成令牌" });
    for (const scope of ["project", "quote"]) {
      if (scope === "quote") {
        await page.getByLabel("项目查询", { exact: true }).uncheck();
        await expect(generate).toBeDisabled();
        await page.getByLabel("报价管理", { exact: true }).check();
      }
      const name = `client-${scope}-${width}`;
      await page.getByLabel("令牌用途").fill(name);
      await generate.click();
      await page.getByRole("button", { name: "验证连接" }).click();
      const result = page.getByText(/工作台连接成功/);
      await expect(result).toBeVisible();
      if (scope === "project") {
        await expect(result).toHaveText(`工作台连接成功，可用工具 12 个：${projectQueryNames.join("、")}`);
      } else {
        await expect(result).toContainText("list_quote_baselines");
        await expect(result).not.toContainText(new RegExp([...projectQueryNames, "download_project_file"].join("|")));
      }
      await page.getByRole("button", { name: "隐藏令牌" }).click();
      await page.reload();
      await summary.click();
      await expect(page.getByRole("button", { name: "验证连接" })).toHaveCount(0);
      const row = page.getByText(name, { exact: true }).locator("../..");
      await row.getByRole("button", { name: "撤销" }).click();
      await page.getByRole("button", { name: "确认撤销" }).click();
      await expect(row.getByRole("button", { name: "撤销" })).toHaveCount(0);
    }
  });
}
