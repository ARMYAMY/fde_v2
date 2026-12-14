import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440, 1024, 390, 375]) {
  test(`creates and edits a zero-visit customer from the directory at ${width}px`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await loginProjectUser(page);
    await page.goto("/#/customers");

    const name = `虚构主档 ${width} ${Date.now()}`;
    await page.getByRole("button", { name: "新建客户" }).click();
    let dialog = page.getByRole("dialog", { name: "新建客户" });
    await dialog.getByLabel("客户名称").fill("   ");
    await dialog.getByRole("button", { name: "保存客户" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("请输入客户名称");
    await dialog.getByLabel("客户名称").fill(name);
    await dialog.getByRole("button", { name: "保存客户" }).click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    const profileUrl = page.url();
    await expect(page.getByText("0 次拜访", { exact: true })).toBeVisible();
    await expect(page.getByText("暂无拜访记录")).toBeVisible();
    await expect(page.locator("dt").filter({ hasText: "最近拜访" }).locator("..").locator("dd")).toHaveText("—");
    await page.reload();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();

    await page.getByRole("link", { name: "客户总览", exact: true }).last().click();
    await page.getByRole("button", { name: "新建客户" }).click();
    dialog = page.getByRole("dialog", { name: "新建客户" });
    await dialog.getByLabel("客户名称").fill(`  ${name}  `);
    await dialog.getByRole("button", { name: "保存客户" }).click();
    await expect(dialog.getByRole("alert")).toContainText("已存在同名客户");
    await dialog.getByRole("link", { name: "打开已有客户" }).click();
    await expect(page).toHaveURL(profileUrl);

    await page.getByRole("button", { name: "编辑客户资料" }).click();
    dialog = page.getByRole("dialog", { name: "编辑客户资料" });
    const renamed = `${name} 已更新`;
    await dialog.getByLabel("客户名称").fill(renamed);
    await dialog.getByLabel("所属行业").fill("软件行业");
    await dialog.getByLabel("当前重点方向阶段").selectOption({ label: "虚构商机阶段" });
    await dialog.getByRole("button", { name: "保存客户" }).click();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText("软件行业", { exact: true })).toBeVisible();
    await expect(page.getByText("虚构商机阶段", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "编辑客户资料" }).click();
    await dialog.getByLabel("所属行业").fill("");
    await dialog.getByRole("button", { name: "保存客户" }).click();
    await expect(dialog.getByRole("alert")).toContainText("客户已有行业");
    await testInfo.attach("customer-master-dialog", { body: await page.screenshot(), contentType: "image/png" });
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(page.getByText("软件行业", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
  });
}

test("a separate session sees only the directory card and cannot read or save a master", async ({ browser, page }) => {
  await loginProjectUser(page);
  const name = `只读测试客户 ${Date.now()}`;
  const master = await projectApi(page).customerGroup.createMaster.mutate({ name });
  const context = await browser.newContext();
  try {
    const separate = await context.newPage();
    await loginProjectUser(separate, "fixture-viewer");
    await separate.goto("/#/customers");
    await expect(separate.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(separate.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
    await separate.goto(`/#/customers/profile?groupId=${master.id}`);
    await expect(separate.getByRole("alert")).toContainText("暂无该客户主档的查看权限");
    await expect(separate.getByRole("button", { name: "编辑客户资料" })).toHaveCount(0);
    await expect(projectApi(separate).customerGroup.updateMaster.mutate({ groupId: master.id, name: "未获授权" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  } finally {
    await context.close();
  }
});

test("renaming an existing client keeps its visit, project and knowledge-pack return route", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `历史关联客户 ${Date.now()}`;
  const master = await api.customerGroup.createMaster.mutate({ name });
  const slug = `fixture-customer-master-${master.id}`;
  await api.customer.create.mutate({ name, slug, summary: "历史拜访原摘要", data: {} });
  const projectName = `关联项目 ${master.id}`;
  const project = await api.project.create.mutate({ customerGroupId: master.id, ownerUserId: 2, name: projectName, businessType: "project" });
  const before = await api.project.get.query({ projectId: project.id });

  const legacyPath = `/#/customers/${encodeURIComponent(slug)}`;
  await page.goto(legacyPath);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "编辑客户资料" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑客户资料" });
  const renamed = `${name} 已改名`;
  await dialog.getByLabel("客户名称").fill(renamed);
  await dialog.getByLabel("当前重点方向阶段").selectOption({ label: "虚构商机阶段" });
  await dialog.getByRole("button", { name: "保存客户" }).click();
  await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
  await expect(page.getByText("历史拜访原摘要", { exact: true }).first()).toBeVisible();
  await page.getByRole("navigation", { name: "客户详情页签" }).getByRole("link", { name: "关联项目", exact: true }).click();
  await expect(page.getByRole("link", { name: projectName, exact: true })).toBeVisible();
  expect((await api.project.get.query({ projectId: project.id })).project.stageId).toBe(before.project.stageId);

  const path = page.url();
  await page.getByRole("navigation").getByRole("button", { name: "知识包生成", exact: true }).click();
  await page.getByRole("link", { name: "返回客户详情", exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
  await page.goto(legacyPath);
  await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
});
