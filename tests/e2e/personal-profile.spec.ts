import { test, expect } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";

test("personal settings save and restore a browser-local avatar without editing the account", async ({ page }, info) => {
  await page.goto("/#/login");
  await page.locator("#auth-username").fill("fixture-member");
  await page.locator("#auth-password").fill("fixture-browser-password-123");
  await page.locator("form button[type=submit]").click();
  await expect(page).not.toHaveURL(/#\/login$/);
  await page.goto("/#/system-settings/personal");
  const errors: string[] = [];
  page.on("pageerror", err => errors.push(err.name));
  const image = page.getByAltText("头像预览");
  const input = page.getByLabel("选择个人头像");
  await input.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("invalid") });
  await expect(page.getByText(/图片无法读取/)).toBeVisible();
  await input.setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: createCanvas(30, 20).toBuffer("image/png") });
  await expect(image).toBeVisible();
  await page.getByRole("button", { name: "保存头像" }).click();
  await expect(page.getByText("头像已保存")).toBeVisible();
  await page.reload();
  await expect(image).toBeVisible();
  await expect(page.getByLabel("原密码", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "显示原密码" }).click();
  await expect(page.getByLabel("原密码", { exact: true })).toHaveAttribute("type", "text");
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width >= 1024 ? 900 : 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach("personal-" + width, { body: await page.screenshot(), contentType: "image/png" });
  }
  await page.getByRole("button", { name: "恢复默认" }).click();
  await page.getByRole("button", { name: "保存头像" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "个人资料" })).toBeVisible();
  await expect(image).toHaveCount(0);
  expect(errors).toEqual([]);
});
