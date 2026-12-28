import { expect, test } from "@playwright/test";

test("preserves internal spaces in existing local usernames when requesting help", async ({ page }) => {
  await page.goto("/#/login");
  const username = "test  member";
  await page.locator("#auth-username").fill(username);
  await page.getByRole("button", { name: "忘记密码？" }).click();
  const copy = page.getByRole("button", { name: "复制申请说明" });
  await expect(copy).toBeEnabled();
  expect(await page.getByText(/工作台用户名为/).textContent()).toContain("「" + username + "」");
  await page.getByLabel("工作台用户名").fill("test\u202emember");
  await expect(copy).toBeDisabled();
  await page.getByLabel("工作台用户名").fill(username);
  await page.getByRole("button", { name: "返回登录" }).click();
  await expect(page.locator("#auth-username")).toHaveValue(username);
});

test("password help never looks up a member or copies their password", async ({ page }, info) => {
  await page.goto("/#/login");
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.name));
  page.on("request", request => {
    if (request.url().includes("/api/")) requests.push(request.method());
  });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async () => { throw new Error("no clipboard"); } },
  }));
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width >= 1024 ? 900 : 844 });
    await page.locator("#auth-username").fill("test-member");
    await info.attach("login-" + width, { body: await page.screenshot(), contentType: "image/png" });
    await page.locator("#auth-password").fill("test-only-unsent");
    await page.getByRole("button", { name: "忘记密码？" }).click();
    await expect(page.getByRole("heading", { name: "找回密码" })).toBeVisible();
    await expect(page.getByLabel("工作台用户名")).toHaveValue("test-member");
    await expect(page.locator("body")).not.toContainText("test-only-unsent");
    await page.getByRole("button", { name: "复制申请说明" }).click();
    await expect(page.getByRole("status")).toContainText("手动选中");
    await expect(page.getByRole("link", { name: "GitHub 找回密码" })).toHaveAttribute("href", "https://github.com/password_reset");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach("recovery-" + width, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    await page.getByRole("button", { name: "使用已保存的恢复码" }).click();
    await expect(page.getByLabel("一次性恢复码")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach("redeem-" + width, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    await page.getByLabel("一次性恢复码").fill("unused-fixture");
    await page.getByLabel("新密码", { exact: true }).fill("Fixture-Recovery-2026!");
    await page.getByLabel("确认新密码").fill("different");
    await page.getByRole("button", { name: "重置并返回登录" }).click();
    await expect(page.getByRole("alert")).toContainText("两次新密码输入不一致");
    await page.getByRole("button", { name: "改用管理员协助" }).click();
    await page.getByRole("button", { name: "返回登录" }).click();
    await expect(page.locator("#auth-password")).toHaveValue("");
  }
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});
