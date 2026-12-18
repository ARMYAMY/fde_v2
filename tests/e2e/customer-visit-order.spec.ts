import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test.use({ timezoneId: "Asia/Shanghai" });

const earlyVisitAt = Date.parse("2026-12-01T10:00:00+08:00") / 1000;
const recentVisitAt = Date.parse("2026-12-17T10:00:00+08:00") / 1000;
const pendingVisitAt = Date.parse("2026-12-18T00:00:00+08:00") / 1000;

function visitList(page: Page) {
  return page.getByRole("heading", { name: "沟通记录", exact: true }).locator("../..");
}

function browserErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}

for (const width of [1440, 1024, 390, 375]) {
  test(`backfilled visits preserve actual visit order, latest summary and explicit selection at ${width}px`, async ({ page }, testInfo) => {
    const errors = browserErrors(page);
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const name = `虚构日期排序客户 ${width} ${randomUUID()}`;
    const master = await api.customerGroup.createMaster.mutate({ name });
    const recentSummary = "虚构12月17日已整理摘要";
    const earlySummary = "虚构12月1日补录摘要";
    const recent = await api.customer.createFromPack.mutate({
      name, slug: `fixture-order-recent-${master.id}`, customerGroupId: master.id,
      visitAt: recentVisitAt, visitNumber: 2, visitPurpose: "近期已整理拜访",
      summary: recentSummary, data: {}, transcriptText: "虚构12月17日原稿",
    });
    const registeredRecent = await api.customer.getBySlug.query({ slug: recent.slug });
    // SQLite timestamps use seconds; cross that boundary so createdAt sorting must fail this fixture.
    await expect.poll(() => Math.floor(Date.now() / 1000), { timeout: 2_000, intervals: [100] })
      .toBeGreaterThan(registeredRecent!.createdAt!.getTime() / 1000);
    const early = await api.customer.createFromPack.mutate({
      name, slug: `fixture-order-early-${master.id}`, customerGroupId: master.id,
      visitAt: earlyVisitAt, visitNumber: 1, visitPurpose: "补录早期拜访",
      summary: earlySummary, data: {}, transcriptText: "虚构12月1日原稿",
    });
    const pendingOriginal = "虚构12月18日最新待整理原文";
    const pending = await api.customer.saveVisitMaterials.mutate({
      submissionId: randomUUID(), customerGroupId: master.id,
      visitAt: pendingVisitAt, visitNumber: 3, visitPurpose: "最新待整理拜访",
      content: pendingOriginal,
    });
    const persisted = await api.customerGroup.getMaster.query({ groupId: master.id });
    expect(persisted!.visits.map(visit => visit.id)).toEqual([pending.visitId, recent.customerId, early.customerId]);
    const recentRow = persisted!.visits.find(visit => visit.id === recent.customerId)!;
    const earlyRow = persisted!.visits.find(visit => visit.id === early.customerId)!;
    expect(earlyRow.id).toBeGreaterThan(recentRow.id);
    expect(earlyRow.createdAt!.getTime()).toBeGreaterThan(recentRow.createdAt!.getTime());

    const writes: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && /\/api\/(ai\/|trpc\/)/.test(request.url())) writes.push(request.url());
    });
    await page.goto("/#/customers");
    await page.reload();
    await page.getByRole("textbox", { name: "搜索客户", exact: true }).fill(name);
    await page.getByRole("link", { name: new RegExp(name) }).click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    const latestSummary = page.getByRole("heading", { name: "最近一次已整理沟通", exact: true }).locator("../..");
    await expect(latestSummary).toContainText(recentSummary);
    await expect(latestSummary).not.toContainText(earlySummary);

    await page.getByRole("button", { name: "单次会议", exact: true }).click();
    await expect(page.getByRole("button", { name: /^第2次拜访/, pressed: true })).toBeVisible();
    await expect(page.getByText(recentSummary, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(earlySummary, { exact: true })).toHaveCount(0);
    await page.getByRole("navigation", { name: "客户详情页签" }).getByRole("link", { name: "沟通记录", exact: true }).click();
    const list = visitList(page);
    await expect(list.locator("button > span:first-child")).toHaveText([
      "第3次拜访 · 最新待整理拜访", "第2次拜访 · 近期已整理拜访", "第1次拜访 · 补录早期拜访",
    ]);
    await expect(list.getByRole("button", { name: /^第3次拜访/ })).toContainText("拜访时间 2026/12/18");
    await expect(list.getByRole("button", { name: /^第2次拜访/ })).toContainText("拜访时间 2026/12/17");
    await expect(list.getByRole("button", { name: /^第1次拜访/ })).toContainText("拜访时间 2026/12/1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await testInfo.attach(`customer-visit-order-${width}`, {
      body: await list.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });

    await list.getByRole("button", { name: /^第3次拜访/ }).click();
    await page.getByText("查看原文", { exact: true }).click();
    await expect(page.getByText(pendingOriginal, { exact: true })).toBeVisible();
    await list.getByRole("button", { name: /^第1次拜访/ }).click();
    await page.getByRole("button", { name: "查看本次会议分析", exact: true }).click();
    await expect(page.getByText(earlySummary, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^第1次拜访/, pressed: true })).toBeVisible();
    const selectedPath = page.url();
    expect(new URLSearchParams(new URL(selectedPath).hash.split("?")[1]).get("visit")).toBe(early.slug);
    await page.reload();
    await expect(page).toHaveURL(selectedPath);
    await expect(page.getByText(earlySummary, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^第1次拜访/, pressed: true })).toBeVisible();

    for (const legacyKey of [name, recent.slug]) {
      await page.goto(`/#/customers/${encodeURIComponent(legacyKey)}?view=overview&scope=meeting&visit=${encodeURIComponent(early.slug)}`);
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^第1次拜访/, pressed: true })).toBeVisible();
      await expect(page.getByText(earlySummary, { exact: true }).first()).toBeVisible();
      await expect(page.getByText(recentSummary, { exact: true })).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("same-time visits retain registration order and missing visit dates remain readable at the end", async ({ page }) => {
  const errors = browserErrors(page);
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `虚构同日与缺日期客户 ${randomUUID()}`;
  const master = await api.customerGroup.createMaster.mutate({ name });
  const first = await api.customer.createFromPack.mutate({
    name, slug: `fixture-order-tie-first-${master.id}`, customerGroupId: master.id,
    visitAt: earlyVisitAt, visitNumber: 1, visitPurpose: "同时先登记", summary: "同时先登记摘要", data: {},
  });
  const second = await api.customer.createFromPack.mutate({
    name, slug: `fixture-order-tie-second-${master.id}`, customerGroupId: master.id,
    visitAt: earlyVisitAt, visitNumber: 2, visitPurpose: "同时后登记", summary: "同时后登记摘要", data: {},
  });
  const missingSlug = `fixture-order-missing-${master.id}`;
  await api.customer.create.mutate({ name, slug: missingSlug, summary: "缺日期旧记录摘要", data: {} });
  const persisted = await api.customerGroup.getMaster.query({ groupId: master.id });
  const missing = persisted!.visits.find(visit => visit.slug === missingSlug)!;
  expect(missing.visitAt).toBeNull();
  expect(second.customerId).toBeGreaterThan(first.customerId);
  expect(persisted!.visits.map(visit => visit.id)).toEqual([second.customerId, first.customerId, missing.id]);

  await page.goto(`/#/customers/profile?groupId=${master.id}`);
  await expect(page.getByText("同时后登记摘要", { exact: true })).toBeVisible();
  await expect(page.getByText("缺日期旧记录摘要", { exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "客户详情页签" }).getByRole("link", { name: "沟通记录", exact: true }).click();
  const list = visitList(page);
  const expectedLabels = ["第2次拜访 · 同时后登记", "第1次拜访 · 同时先登记", "拜访 #1"];
  await expect(list.locator("button > span:first-child")).toHaveText(expectedLabels);
  await expect(list.getByRole("button", { name: /^拜访 #1/ })).toContainText("登记时间");
  await list.getByRole("button", { name: /^拜访 #1/ }).click();
  await page.getByRole("button", { name: "查看本次会议分析", exact: true }).click();
  await expect(page.getByText("缺日期旧记录摘要", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "返回沟通记录", exact: true }).click();
  await page.reload();
  await expect(list.locator("button > span:first-child")).toHaveText(expectedLabels);
  await expect(list.getByRole("button", { name: /^拜访 #1/, pressed: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Invalid Date");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  expect(errors).toEqual([]);
});

test("controlled invalid legacy date responses keep registration and unknown-time fallbacks readable", async ({ page }) => {
  const errors = browserErrors(page);
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `虚构非法日期兼容客户 ${randomUUID()}`;
  const master = await api.customerGroup.createMaster.mutate({ name });
  const registered = await api.customer.createFromPack.mutate({
    name, slug: `fixture-order-invalid-visit-${master.id}`, customerGroupId: master.id,
    visitAt: earlyVisitAt, visitNumber: 1, visitPurpose: "登记时间回退", summary: "登记时间回退摘要", data: {},
  });
  const unknown = await api.customer.createFromPack.mutate({
    name, slug: `fixture-order-invalid-both-${master.id}`, customerGroupId: master.id,
    visitAt: recentVisitAt, visitNumber: 2, visitPurpose: "时间未记录回退", summary: "时间未记录回退摘要", data: {},
  });
  const persisted = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(persisted!.visits.every(visit => Number.isFinite(visit.visitAt!.getTime()) && Number.isFinite(visit.createdAt!.getTime())))
    .toBe(true);
  let patchedResponses = 0;
  await page.route(/\/api\/trpc\/[^?]*customerGroup\.getMaster/, async route => {
    const upstream = await route.fetch();
    const body = await upstream.json();
    for (const entry of Array.isArray(body) ? body : [body]) {
      const data = entry.result?.data;
      if (data?.json?.id !== master.id) continue;
      expect(data.json.visits.map((visit: { id: number }) => visit.id)).toEqual([unknown.customerId, registered.customerId]);
      expect(data.meta?.values?.lastVisitAt).toEqual(["Date"]);
      expect(data.meta?.referentialEqualities?.lastVisitAt).toContain("visits.0.visitAt");
      // SuperJSON restores the shared Date from this representative path after its value annotations.
      data.json.lastVisitAt = "invalid-legacy-date";
      for (const [index, visit] of data.json.visits.entries()) {
        expect(data.meta?.values?.[`visits.${index}.visitAt`]).toEqual(["Date"]);
        visit.visitAt = "invalid-legacy-date";
        if (visit.id === unknown.customerId) {
          expect(data.meta?.values?.[`visits.${index}.createdAt`]).toEqual(["Date"]);
          visit.createdAt = "invalid-legacy-date";
        }
      }
      patchedResponses += 1;
    }
    // Only the historical response boundary is simulated; persisted fixture dates remain valid.
    await route.fulfill({ response: upstream, json: body });
  });

  await page.goto(`/#/customers/profile?groupId=${master.id}&view=visits`);
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  await expect.poll(() => patchedResponses).toBeGreaterThan(0);
  const list = visitList(page);
  const expectedLabels = ["第1次拜访 · 登记时间回退", "第2次拜访 · 时间未记录回退"];
  await expect(list.locator("button > span:first-child")).toHaveText(expectedLabels);
  await expect(list.getByRole("button", { name: /^第1次拜访/ })).toContainText("登记时间");
  await expect(list.getByRole("button", { name: /^第2次拜访/ })).toContainText("时间未记录");
  await expect(list.getByRole("button", { name: /^第1次拜访/, pressed: true })).toBeVisible();
  await list.getByRole("button", { name: /^第2次拜访/ }).click();
  await page.getByRole("button", { name: "查看本次会议分析", exact: true }).click();
  await expect(page.getByText("时间未记录回退摘要", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^第2次拜访/, pressed: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Invalid Date");
  await page.getByRole("button", { name: "返回沟通记录", exact: true }).click();
  await page.reload();
  await expect.poll(() => patchedResponses).toBeGreaterThan(1);
  await expect(list.locator("button > span:first-child")).toHaveText(expectedLabels);
  await expect(list.getByRole("button", { name: /^第2次拜访/, pressed: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Invalid Date");
  expect(patchedResponses).toBeGreaterThan(0);
  const after = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(after!.visits.find(visit => visit.id === registered.customerId)!.visitAt!.getTime()).toBe(earlyVisitAt * 1000);
  expect(after!.visits.every(visit => Number.isFinite(visit.createdAt!.getTime()))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  expect(errors).toEqual([]);
});

test("zero visits and pending-only histories keep readable empty states and select the latest actual visit", async ({ page }) => {
  const errors = browserErrors(page);
  await loginProjectUser(page);
  const api = projectApi(page);
  const empty = await api.customerGroup.createMaster.mutate({ name: `虚构无拜访客户 ${randomUUID()}` });
  await page.goto(`/#/customers/profile?groupId=${empty.id}`);
  await expect(page.getByRole("heading", { level: 1, name: empty.name, exact: true })).toBeVisible();
  const emptyMaster = page.getByRole("heading", { name: "客户主档", exact: true }).locator("../..");
  await expect(emptyMaster.locator("dt").filter({ hasText: "拜访数" }).locator("..").locator("dd")).toHaveText("0 次拜访");
  await expect(emptyMaster.getByText("暂无拜访记录", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "最近一次已整理沟通", exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "客户详情页签" }).getByRole("link", { name: "沟通记录", exact: true }).click();
  await expect(visitList(page).getByText("暂无拜访记录", { exact: true })).toBeVisible();
  await expect(visitList(page).getByRole("button")).toHaveCount(0);

  const pendingMaster = await api.customerGroup.createMaster.mutate({ name: `虚构全待整理客户 ${randomUUID()}` });
  const recent = await api.customer.saveVisitMaterials.mutate({
    submissionId: randomUUID(), customerGroupId: pendingMaster.id,
    visitAt: pendingVisitAt, visitNumber: 2, content: "全待整理客户最新原文",
  });
  await api.customer.saveVisitMaterials.mutate({
    submissionId: randomUUID(), customerGroupId: pendingMaster.id,
    visitAt: earlyVisitAt, visitNumber: 1, content: "全待整理客户补录旧原文",
  });
  await page.goto(`/#/customers/profile?groupId=${pendingMaster.id}`);
  await expect(page.getByRole("heading", { level: 1, name: pendingMaster.name, exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "客户详情页签" }).getByRole("link", { name: "沟通记录", exact: true }))
    .toHaveAttribute("aria-current", "page");
  const list = visitList(page);
  await expect(list.locator("button > span:first-child")).toHaveText(["第2次拜访", "第1次拜访"]);
  await expect(list.getByRole("button", { name: /^第2次拜访/, pressed: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "最近一次已整理沟通", exact: true })).toHaveCount(0);
  await page.getByText("查看原文", { exact: true }).click();
  await expect(page.getByText("全待整理客户最新原文", { exact: true })).toBeVisible();
  await page.reload();
  await expect(list.getByRole("button", { name: /^第2次拜访/, pressed: true })).toBeVisible();
  expect((await api.customerGroup.getMaster.query({ groupId: pendingMaster.id }))!.visits[0].id).toBe(recent.visitId);
  await expect(page.locator("body")).not.toContainText("Invalid Date");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  expect(errors).toEqual([]);
});
