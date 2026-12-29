import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function selectTarget(page: Page, keyword: string) {
  await page.getByLabel("申请对象").fill(keyword);
  await page.getByRole("button", { name: "查询", exact: true }).click();
  const choose = page.getByRole("button", { name: "选择", exact: true });
  await expect(choose).toBeEnabled();
  await choose.click();
}

async function apply(page: Page, reason: string) {
  await page.getByLabel("申请理由").fill(reason);
  await page.getByRole("button", { name: "提交申请" }).click();
  await expect(page).toHaveURL(/#\/access\?view=mine$/);
}

test("project link and information center share one request and approval survives refresh", async ({ page, browser }) => {
  await loginProjectUser(page);
  const owner = projectApi(page);
  const project = await owner.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "合成受限交接 " + Date.now(), businessType: "project", accessLevel: "restricted" });
  const ctx = await browser.newContext({ baseURL: new URL(page.url()).origin });
  ctx.setDefaultTimeout(8_000);
  try {
    const reader = await ctx.newPage();
    await loginProjectUser(reader, "fixture-viewer");
    await reader.goto("/#/projects/" + project.id);
    await expect(reader.getByRole("heading", { name: "项目不存在或无权访问" })).toBeVisible();
    await expect(reader.getByText(project.name, { exact: true })).toHaveCount(0);
    await reader.getByRole("link", { name: "申请访问" }).click();
    await reader.getByLabel("申请对象").fill("不存在的编号");
    await reader.getByRole("button", { name: "查询", exact: true }).click();
    await expect(reader.getByText("未找到可申请的对象")).toBeVisible();
    await selectTarget(reader, project.code);
    await apply(reader, "初次申请查阅");
    await expect(reader.getByText("初次申请查阅")).toBeVisible();
    await reader.getByRole("link", { name: "申请访问" }).click();
    // The sidebar also offers 项目 and may already be mounted before the application form.
    const form = reader.getByRole("main");
    await expect(form.getByRole("heading", { name: "申请只读访问" })).toBeVisible();
    await form.getByRole("button", { name: "项目", exact: true, pressed: false }).click();
    await expect(form.getByLabel("申请对象")).toHaveAttribute("placeholder", "请输入完整项目编号");
    await selectTarget(reader, project.code);
    await apply(reader, "不覆盖原始理由");
    await reader.reload();
    const mine = reader.locator("article").filter({ hasText: project.name });
    await expect(mine).toHaveCount(1);
    await expect(mine).toContainText("初次申请查阅");
    await expect(mine).toContainText("待审批");
    await page.reload();
    await page.getByTitle("信息中心", { exact: true }).click();
    const card = page.locator("article").filter({ hasText: project.name });
    await expect(card).toContainText("初次申请查阅");
    await card.getByLabel("处理意见").fill("同意查阅");
    await page.route("**/api/trpc/*accessRequest.inbox*", route => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "暂时无法读取申请" })).toBeVisible();
    await expect(card.getByRole("button", { name: "同意", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(card.getByLabel("处理意见")).toHaveValue("同意查阅");
    await card.getByRole("button", { name: "同意", exact: true }).click();
    await page.getByRole("button", { name: "确认同意" }).click();
    await expect(card).toHaveCount(0);
    await page.getByRole("link", { name: "已处理", exact: true }).click();
    await expect(card).toContainText("同意查阅");
    await reader.reload();
    await expect(mine).toContainText("已同意");
    await expect(mine).toContainText("同意查阅");
    const detail = await projectApi(reader).project.get.query({ projectId: project.id });
    expect(detail.abilities).toMatchObject({ canEdit: false, canManage: false });
  } finally {
    await ctx.close();
  }
});

test("customer rejection, retry and inbox reopening use real records on narrow and wide screens", async ({ page, browser }, info) => {
  await loginProjectUser(page);
  const group = await projectApi(page).customerGroup.createMaster.mutate({ name: "合成客户申请" + Date.now() });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 844 } });
  try {
    const reader = await ctx.newPage();
    await loginProjectUser(reader, "fixture-member");
    await reader.getByRole("button", { name: "打开侧边栏" }).click();
    await reader.getByTitle("信息中心", { exact: true }).click();
    await reader.getByRole("link", { name: "申请访问" }).click();
    await selectTarget(reader, group.name);
    await apply(reader, "查阅背景");
    const mine = reader.locator("article").filter({ hasText: group.name });
    await expect(mine).toContainText("待审批");
    await page.getByTitle("信息中心", { exact: true }).click();
    const card = page.locator("article").filter({ hasText: group.name });
    await expect(card).toBeVisible();
    for (const width of [1440, 1024, 390, 375]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await expect(card.getByRole("button", { name: "拒绝" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await info.attach("inbox-" + width, { body: await page.screenshot(), contentType: "image/png" });
    }
    await card.getByRole("button", { name: "拒绝" }).click();
    await page.getByRole("button", { name: "确认拒绝" }).click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "信息中心" })).toBeVisible();
    await reader.route("**/api/trpc/*accessRequest.inbox*", route => route.abort(), { times: 1 });
    await reader.reload();
    await reader.getByRole("button", { name: "重试", exact: true }).click();
    await expect(mine).toContainText("已拒绝");
    await reader.reload();
    await expect(mine).toContainText("已拒绝");
  } finally {
    await ctx.close();
  }
});

test("a draft does not restore actions after the request was transferred during a failed refresh", async ({ page, browser }) => {
  await loginProjectUser(page);
  const owner = projectApi(page);
  const group = await owner.customerGroup.createMaster.mutate({ name: "交接中" + Date.now() });
  const ctx = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const reader = await ctx.newPage();
    await loginProjectUser(reader, "fixture-viewer");
    await projectApi(reader).accessRequest.submit.mutate({ objectType: "customer", objectId: group.id, reason: "查阅" });
    await page.goto("/#/access");
    const card = page.locator("article").filter({ hasText: group.name });
    await card.getByLabel("处理意见").fill("交接前草稿");
    await page.route("**/api/trpc/*accessRequest.inbox*", route => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    const retry = page.getByRole("button", { name: "重试", exact: true });
    await expect(retry).toBeVisible();
    await owner.customerGroup.transferOwner.mutate({ groupId: group.id, expectedOwnerUserId: 2, ownerUserId: 3 });
    await retry.click();
    await expect(page.getByRole("region", { name: "待我审批" })).toBeVisible();
    await expect(card).toHaveCount(0);
    await expect(page.locator("textarea").filter({ hasText: "交接前草稿" })).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("administrator acts for the current owner and all three accounts see the same result", async ({ page, browser }) => {
  await loginProjectUser(page);
  const customer = await projectApi(page).customerGroup.createMaster.mutate({ name: "代办验收" + Date.now() });
  const readerContext = await browser.newContext();
  const adminContext = await browser.newContext();
  try {
    const reader = await readerContext.newPage();
    await loginProjectUser(reader, "fixture-viewer");
    await projectApi(reader).accessRequest.submit.mutate({
      objectType: "customer", objectId: customer.id, reason: "查阅客户背景",
    });
    await page.goto("/#/access?view=all");
    const card = (actor: Page) => actor.locator("article").filter({ hasText: customer.name });
    await expect(card(page)).toContainText("待审批");
    await expect(page.getByRole("link", { name: "全部申请" })).toHaveCount(0);
    const admin = await adminContext.newPage();
    await loginProjectUser(admin, "fixture-admin");
    await admin.goto("/#/access");
    await admin.getByRole("link", { name: "全部申请" }).click();
    await expect(card(admin)).toContainText("将代 fixture-owner 审批");
    await card(admin).getByRole("button", { name: "同意", exact: true }).click();
    await expect(admin.getByText("代 fixture-owner 同意访问申请？", { exact: true })).toBeVisible();
    await admin.getByRole("button", { name: "确认同意" }).click();
    const history = "处理人 fixture-admin（代 fixture-owner 审批）";
    await expect(card(admin)).toContainText(history);
    await admin.reload();
    await expect(card(admin)).toContainText(history);
    await page.reload();
    await expect(page.getByRole("region", { name: "待我审批" })).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await page.getByRole("link", { name: "已处理" }).click();
    await expect(card(page)).toContainText(history);
    await reader.goto("/#/access?view=mine");
    await expect(card(reader)).toContainText(history);
    await expect(card(reader)).toContainText("已同意");
  } finally {
    await adminContext.close();
    await readerContext.close();
  }
});
