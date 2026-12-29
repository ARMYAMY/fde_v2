import { test, expect } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { loginProjectUser } from "../support/projectBrowser";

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

test("avatar save can be retried and a second account cannot see the first avatar", async ({ page }) => {
  const preview = page.getByAltText("头像预览");
  const save = page.getByRole("button", { name: "保存头像" });
  async function openProfile(username: string) {
    await loginProjectUser(page, username);
    await page.goto("/#/account");
    await expect(page.getByRole("heading", { name: "个人资料" })).toBeVisible();
    await expect(page.getByText(username + " · ")).toBeVisible();
  }
  async function signOut() {
    const response = page.waitForResponse(r => r.url().includes("auth.logout") && r.request().method() === "POST");
    await page.getByRole("button", { name: "退出登录" }).click();
    expect((await response).ok()).toBe(true);
    await expect(page).toHaveURL(/#\/login$/);
  }

  await openProfile("fixture-member");
  await page.getByLabel("选择个人头像").setInputFiles({
    name: "member.png", mimeType: "image/png", buffer: createCanvas(24, 18).toBuffer("image/png"),
  });
  await expect(preview).toBeVisible();
  const original = await preview.getAttribute("src");
  expect(original).toMatch(/^data:image\/png;base64,/);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("fde.profile.avatar.")) {
        Storage.prototype.setItem = setItem;
        throw new DOMException("Storage full", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    };
  });
  await save.click();
  await expect(page.getByText(/保存失败，请检查浏览器存储空间/)).toBeVisible();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText("头像已保存")).toBeVisible();
  await signOut();
  await openProfile("fixture-admin");
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole("button", { name: "恢复默认" })).toBeDisabled();
  await signOut();
  await openProfile("fixture-member");
  await expect(preview).toHaveAttribute("src", original!);
});
