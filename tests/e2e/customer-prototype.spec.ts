import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

function detailNavigation(page: Page) {
  return page.getByRole("navigation", { name: "客户详情页签" });
}

for (const width of [1440, 1024, 390, 375]) {
  test(`customer views retain the selected visit without starting AI at ${width}px`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    const writes: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const capture = async (name: string, allWidths = false) => {
      // Keep readable evidence within the existing 4 MiB browser-report budget.
      if (allWidths || width === 1440 || width === 390) {
        await testInfo.attach(`${name}-${width}`, {
          body: await page.screenshot({ type: "jpeg", quality: 65 }), contentType: "image/jpeg",
        });
      }
    };
    await loginProjectUser(page);
    const api = projectApi(page);
    const name = `虚构融合版客户 ${width} ${Date.now()}`;
    const master = await api.customerGroup.createMaster.mutate({ name, industry: "虚构制造行业" });
    const slug = `fixture-prototype-${master.id}`;
    await api.customer.create.mutate({ name, slug, summary: "旧会议的独立摘要", data: {} });
    const [oldVisit] = await api.customer.listByName.query({ name });
    // The legacy create endpoint leaves groupId empty; the existing master read links it.
    await api.customerGroup.getMaster.query({ groupId: master.id });
    await api.aggregate.createTalkTrack.mutate({ customerId: oldVisit.id, script: "先核对本次会议目标", scene: "首次沟通" });
    const pending = await api.customer.saveVisitMaterials.mutate({
      submissionId: randomUUID(), customerGroupId: master.id, visitNumber: 2,
      visitPurpose: "核对资料版本", participants: "虚构参与人甲", content: "第二次会议原文，只属于这个客户。",
    });
    page.on("request", request => {
      if (request.method() === "POST" && /\/api\/(ai\/|trpc\/)/.test(request.url())) writes.push(request.url());
    });

    await page.goto("/#/customers");
    // API fixture setup bypasses the UI mutations' cache invalidation.
    await page.reload();
    await page.getByRole("textbox", { name: "搜索客户", exact: true }).fill(name);
    const card = page.getByRole("link", { name: new RegExp(name) });
    await expect(card).toContainText("1 次沟通资料待整理");
    await capture("customer-directory");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await card.click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(detailNavigation(page).getByRole("link")).toHaveText(["客户概览", "沟通记录", "关联项目", "沟通话术"]);
    await expect(page.getByText("旧会议的独立摘要", { exact: true })).toBeVisible();
    await expect(page.getByText("客户累积档案尚未接通", { exact: false })).toBeVisible();
    await capture("customer-overview", true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await detailNavigation(page).getByRole("link", { name: "沟通记录", exact: true }).click();
    await page.getByRole("button", { name: /已保存，待整理/ }).click();
    await expect(page.getByText("虚构参与人甲", { exact: true })).toBeVisible();
    await page.getByText("查看原文", { exact: true }).click();
    await expect(page.getByText("第二次会议原文，只属于这个客户。", { exact: true })).toBeVisible();
    const selectedPath = page.url();
    await page.reload();
    await expect(page).toHaveURL(selectedPath);
    await expect(page.getByRole("button", { name: /已保存，待整理/, pressed: true })).toBeVisible();
    await page.getByRole("link", { name: "记录拜访", exact: true }).click();
    await page.getByRole("link", { name: "返回客户详情", exact: true }).click();
    await expect(page).toHaveURL(selectedPath);
    await expect(page.getByRole("button", { name: /已保存，待整理/, pressed: true })).toBeVisible();
    await capture("customer-visits");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await page.getByRole("button", { name: /已有沟通资料/ }).click();
    await expect(page.getByText("未找到本次拜访的原文。", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "查看本次会议分析", exact: true }).click();
    await expect(page.getByRole("button", { name: "单次会议", exact: true, pressed: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "本周进展", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "关键节点", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "报价", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await detailNavigation(page).getByRole("link", { name: "沟通话术", exact: true }).click();
    await expect(page.getByText("先核对本次会议目标", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "添加话术", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText("先核对本次会议目标", { exact: true })).toBeVisible();
    await detailNavigation(page).getByRole("link", { name: "关联项目", exact: true }).click();
    await expect(page.getByText("暂无可查看的关联项目", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(detailNavigation(page).getByRole("link", { name: "沟通话术", exact: true })).toHaveAttribute("aria-current", "page");
    await capture("customer-talktracks");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect((await api.customerGroup.getMaster.query({ groupId: master.id }))?.visits).toHaveLength(2);
    expect((await api.customer.getVisitMaterials.query({ visitId: pending.visitId }))?.version).toBe(1);
  });
}

test("material read failure can be retried and another customer's visit cannot select its source", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const master = await api.customerGroup.createMaster.mutate({ name: `虚构资料重试 ${Date.now()}` });
  const own = await api.customer.saveVisitMaterials.mutate({ submissionId: randomUUID(), customerGroupId: master.id, content: "当前客户原文" });
  const other = await api.customer.saveVisitMaterials.mutate({ submissionId: randomUUID(), newCustomerName: `另一虚构客户 ${Date.now()}`, content: "另一客户原文" });
  await page.route("**/api/trpc/*customer.getVisitMaterials*", route => route.abort(), { times: 1 });
  await page.goto(`/#/customers/profile?groupId=${master.id}&view=visits&visit=${encodeURIComponent(other.slug)}`);
  await expect(page.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await page.getByText("查看原文", { exact: true }).click();
  await expect(page.getByText("当前客户原文", { exact: true })).toBeVisible();
  await expect(page.getByText("另一客户原文", { exact: true })).toHaveCount(0);
  const current = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(current?.visits.map(visit => visit.id)).toEqual([own.visitId]);
});

test("a separate read-only session can use customer views without edit controls", async ({ page, browser }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `虚构只读会议 ${Date.now()}`;
  const master = await api.customerGroup.createMaster.mutate({ name });
  await api.customer.create.mutate({ name, slug: `fixture-readonly-${master.id}`, data: {} });
  const [visit] = await api.customer.listByName.query({ name });
  await api.aggregate.createTalkTrack.mutate({ customerId: visit.id, script: "仅可查看的话术" });
  const context = await browser.newContext();
  try {
    const viewer = await context.newPage();
    await loginProjectUser(viewer, "fixture-viewer");
    await viewer.goto(`/#/customers/profile?groupId=${master.id}&view=talktracks&visit=${visit.slug}`);
    await expect(viewer.getByText("仅可查看的话术", { exact: true })).toBeVisible();
    await expect(viewer.getByRole("button", { name: "编辑客户资料", exact: true })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "添加话术", exact: true })).toHaveCount(0);
    await expect(projectApi(viewer).aggregate.createTalkTrack.mutate({ customerId: visit.id, script: "未授权修改" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  } finally {
    await context.close();
  }
});
