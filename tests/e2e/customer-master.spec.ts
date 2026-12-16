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
    await page.getByRole("button", { name: "移交负责人" }).click();
    const handover = page.getByRole("dialog", { name: "移交负责人" });
    await expect(handover.getByRole("button", { name: "确认移交" })).toBeDisabled();
    await handover.getByRole("combobox").selectOption({ label: "fixture-viewer" });
    await expect(handover.getByRole("option", { name: "fixture-disabled" })).toHaveCount(0);
    await testInfo.attach("customer-owner-" + width, { body: await page.screenshot(), contentType: "image/png" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await handover.getByRole("button", { name: "取消" }).click();
    await expect(page.getByRole("button", { name: "移交负责人" })).toBeVisible();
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

test("only one admin request can fill a vacant binding and a stale page cannot overwrite it", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const admin = projectApi(page);
  const group = await admin.customerGroup.create.mutate({ name: "无归属交接 " + Date.now() });
  await page.goto("/#/customers/profile?groupId=" + group.id);
  await page.getByRole("button", { name: "指定负责人" }).click();
  const dialog = page.getByRole("dialog", { name: "指定负责人" });
  await dialog.getByRole("combobox").selectOption({ label: "fixture-owner" });
  const attempts = await Promise.allSettled([3, 4].map(ownerUserId =>
    projectApi(page).customerGroup.transferOwner.mutate({ groupId: group.id, expectedOwnerUserId: null, ownerUserId })
  ));
  expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(attempts.filter(result => result.status === "rejected")).toMatchObject([{ reason: { data: { code: "CONFLICT" } } }]);
  const current = await admin.customerGroup.getMaster.query({ groupId: group.id });
  await dialog.getByRole("button", { name: "确认指定" }).click();
  await expect(page.getByRole("button", { name: "移交负责人" })).toBeVisible();
  const refreshed = await admin.customerGroup.getMaster.query({ groupId: group.id });
  expect(refreshed?.ownerUserId).toBe(current?.ownerUserId);
  expect([3, 4]).toContain(refreshed?.ownerUserId);
});

test("customer handover persists for the recipient and removes the old owner's master access", async ({ browser, page }) => {
  await loginProjectUser(page);
  const name = "合成交接客户 " + Date.now();
  const master = await projectApi(page).customerGroup.createMaster.mutate({ name });
  const path = "/#/customers/profile?groupId=" + master.id;
  await page.goto(path);
  await page.getByRole("button", { name: "移交负责人" }).click();
  const dialog = page.getByRole("dialog", { name: "移交负责人" });
  await dialog.getByRole("combobox").selectOption({ label: "fixture-viewer" });
  await dialog.getByRole("button", { name: "确认移交" }).click();
  await expect(page).toHaveURL(/#\/customers$/);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
  await page.goto(path);
  await expect(page.getByRole("alert")).toContainText("暂无该客户主档的查看权限");

  const context = await browser.newContext();
  try {
    const next = await context.newPage();
    await loginProjectUser(next, "fixture-viewer");
    await next.goto(path);
    await expect(next.getByRole("button", { name: "编辑客户资料" })).toBeVisible();
    await next.reload();
    await expect(next.locator("dt").filter({ hasText: "客户负责人" }).locator("..").locator("dd")).toHaveText("fixture-viewer");
    await expect(next.getByRole("button", { name: "移交负责人" })).toBeVisible();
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

test("refresh recovers an owner change after a lost response and a replay cannot transfer twice", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const group = await api.customerGroup.createMaster.mutate({ name: "回执丢失客户 " + Date.now() });
  const groupId = group.id;
  const before = await api.customerGroup.getMaster.query({ groupId });
  await page.goto("/#/customers/profile?groupId=" + groupId);
  await page.getByRole("button", { name: "移交负责人" }).click();
  const dialog = page.getByRole("dialog", { name: "移交负责人" });
  await dialog.getByRole("combobox").selectOption({ label: "fixture-member" });
  let committed = false;
  await page.route("**/api/trpc/customerGroup.transferOwner**", async route => {
    const response = await route.fetch();
    committed = response.ok();
    await route.abort("failed");
  }, { times: 1 });
  await dialog.getByRole("button", { name: "确认移交" }).click();
  const owner = page.locator("dt").filter({ hasText: "客户负责人" }).locator("..").locator("dd");
  await expect(owner).toHaveText("fixture-member");
  expect(committed).toBe(true);
  await page.reload();
  await expect(owner).toHaveText("fixture-member");
  await expect(api.customerGroup.transferOwner.mutate({
    groupId, expectedOwnerUserId: before!.ownerUserId, ownerUserId: 3,
  })).rejects.toMatchObject({ data: { code: "CONFLICT" } });
  expect((await api.customerGroup.getMaster.query({ groupId }))?.ownerUserId).toBe(3);
});

test("business children follow the customer owner even when the old owner created the visit", async ({ page, browser }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = "合成子项交接 " + Date.now();
  const group = await api.customerGroup.createMaster.mutate({ name });
  await api.customer.create.mutate({ name, slug: "owner-write-" + group.id, data: {} });
  const master = await api.customerGroup.getMaster.query({ groupId: group.id });
  const customerId = master!.visits[0].id;
  await api.stakeholder.create.mutate({ customerId, role: "商务" });
  const [contact] = await api.stakeholder.listByCustomer.query({ customerId });
  await api.customerGroup.transferOwner.mutate({ groupId: group.id, expectedOwnerUserId: master!.ownerUserId, ownerUserId: 3 });
  await expect(api.stakeholder.delete.mutate({ id: contact.id })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  const context = await browser.newContext();
  try {
    const next = await context.newPage();
    await loginProjectUser(next, "fixture-member");
    const recipient = projectApi(next);
    await next.goto("/#/customers/profile?groupId=" + group.id);
    await expect(next.getByRole("button", { name: "编辑客户资料" })).toBeVisible();
    await recipient.stakeholder.update.mutate({ id: contact.id, role: "销售" });
    await next.reload();
    expect(await recipient.stakeholder.listByCustomer.query({ customerId })).toMatchObject([{ role: "销售" }]);
    await recipient.stakeholder.delete.mutate({ id: contact.id });
    expect(await recipient.stakeholder.listByCustomer.query({ customerId })).toEqual([]);
  } finally {
    await context.close();
  }
});
