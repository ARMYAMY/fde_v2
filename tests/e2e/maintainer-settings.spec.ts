import { test, expect } from "@playwright/test";
import { loginProjectUser, projectApi, fixturePassword } from "../support/projectBrowser";

test("account recovery and explicit maintainer assignment preserve settings boundaries", async ({ page, browser }) => {
  await page.goto("/#/login");
  await loginProjectUser(page, "fixture-admin");
  const admin = projectApi(page);
  const username = "fixture-settings-maintainer";
  const { id } = await admin.userAdmin.createMember.mutate({ username });
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const member = await context.newPage();
    await member.goto("/#/login");
    await member.getByRole("button", { name: "忘记密码？" }).click();
    await member.getByLabel("工作台用户名").fill(username);
    await member.getByRole("button", { name: "返回登录" }).click();
    await page.goto("/#/system-settings/users");
    await page.getByPlaceholder("搜索姓名或用户名").fill(username);
    const card = page.locator("footer").filter({ has: page.getByRole("button", { name: "更多操作：" + username }) });
    await card.getByRole("button", { name: "开通本地密码" }).click();
    const temp = "Temporary-Account-2026!";
    await page.getByLabel("临时密码", { exact: true }).fill(temp);
    const submit = page.getByRole("button", { name: "确认重置" });
    await expect(submit).toBeDisabled();
    await page.getByLabel(/已独立核实本人身份/).check();
    await submit.click();
    await expect(submit).toHaveCount(0);
    await member.locator("#auth-password").fill(temp);
    await member.locator("form button[type=submit]").click();
    await expect(member).toHaveURL(/#\/account$/);
    await member.getByLabel("原密码", { exact: true }).fill(temp);
    await member.getByLabel("新密码", { exact: true }).fill(fixturePassword);
    await member.getByLabel("确认新密码", { exact: true }).fill(fixturePassword);
    await member.getByRole("button", { name: "保存新密码" }).click();
    await expect(member).toHaveURL(/#\/login$/);
    await loginProjectUser(member, username);
    const self = projectApi(member);
    await expect(self.aiSettings.get.query()).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await member.goto("/#/system-settings/models");
    await expect(member).toHaveURL(/#\/dashboard$/);
    await admin.userAdmin.setRole.mutate({ id, role: "maintainer" });
    await expect(self.auth.me.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await member.goto("/#/login");
    await loginProjectUser(member, username);
    await member.goto("/#/system-settings/models");
    await expect(member.getByRole("heading", { name: "模型接口与兜底" })).toBeVisible();
    await member.reload();
    await expect(member.getByRole("heading", { name: "模型接口与兜底" })).toBeVisible();
    await expect(member.getByRole("tablist", { name: "系统设置内容" }).getByRole("tab"))
      .toHaveText(["个人设置", "公共服务"]);
    expect((await self.auth.me.query()).user.role).toBe("maintainer");
    await self.aiSettings.get.query();
    for (const route of ["ai", "users", "tools", "icons"]) {
      await member.goto("/#/system-settings/" + route);
      await expect(member).toHaveURL(/#\/dashboard$/);
    }
    await admin.userAdmin.setRole.mutate({ id, role: "user" });
    await expect(self.aiSettings.get.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await member.goto("/#/login");
    await loginProjectUser(member, username);
    expect((await self.auth.me.query()).user.role).toBe("user");
    await expect(self.aiSettings.get.query()).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await member.goto("/#/system-settings/models");
    await expect(member).toHaveURL(/#\/dashboard$/);
    await member.goto("/#/system-settings/personal");
    await expect(member.getByRole("tablist", { name: "系统设置内容" }).getByRole("tab"))
      .toHaveText(["个人设置"]);
  } finally { await context.close(); }
});
