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
    await loginProjectUser(page);
    const api = projectApi(page);
    const name = `虚构融合版客户 ${width} ${Date.now()}`;
    const master = await api.customerGroup.createMaster.mutate({ name, industry: "虚构制造行业" });
    const privacy = await api.customerGroup.getContactPrivacy.query({ groupId: master.id });
    if (!privacy.canManage || privacy.ownerUserId === null) throw new Error("Expected the fixture's explicit customer owner");
    // This navigation regression uses a disclosed name independently of the default.
    await api.customerGroup.setContactPrivacy.mutate({ groupId: master.id, anonymous: false,
      expectedVersion: privacy.version, expectedOwnerUserId: privacy.ownerUserId, operationId: randomUUID() });
    const slug = `fixture-prototype-${master.id}`;
    await api.customer.create.mutate({ name, slug, summary: "旧会议的独立摘要", data: {
      stakeholders: [{ speaker: "虚构业务联系人", role: "运营负责人", concerns: ["信息完整性"] }],
      priority_poc_scenarios: [{ name: "原始场景名称" }],
    } });
    const [oldVisit] = await api.customer.listByName.query({ name });
    // The legacy create endpoint leaves groupId empty; the existing master read links it.
    await api.customerGroup.getMaster.query({ groupId: master.id });
    await api.aggregate.createTalkTrack.mutate({ customerId: oldVisit.id, script: "先核对本次会议目标", scene: "首次沟通" });
    await api.pocScenario.create.mutate({ customerId: oldVisit.id, name: "已维护的正式场景", goal: "人工核对结果" });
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
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await card.click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(detailNavigation(page).getByRole("link")).toHaveText(["客户概览", "沟通记录", "关联项目", "沟通话术"]);
    await expect(page.getByText("旧会议的独立摘要", { exact: true })).toBeVisible();
    const overview = page.locator('.customer-overview');
    await expect(overview.getByRole('heading', { name: '客户总览', exact: true })).toBeVisible();
    await expect(overview.getByRole('heading', { name: '业务与需求', exact: true })).toBeVisible();
    await expect(overview.getByRole('heading', { name: '下一步行动', exact: true })).toBeVisible();
    await expect(overview.getByRole('note')).toContainText('单次沟通资料');
    await expect(overview.getByText('虚构业务联系人', { exact: true })).toBeVisible();
    await expect(overview.getByText('已维护的正式场景', { exact: true })).toBeVisible();
    await expect(overview.getByText('原始场景名称', { exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "客户累计承诺", exact: true })).toHaveText("暂无已采用承诺。");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await testInfo.attach(`customer-overview-${width}`, {
      body: await page.screenshot({ fullPage: true }), contentType: 'image/png',
    });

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
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect((await api.customerGroup.getMaster.query({ groupId: master.id }))?.visits).toHaveLength(2);
    expect((await api.customer.getVisitMaterials.query({ visitId: pending.visitId }))?.version).toBe(1);
  });
}

for (const procedure of ["pocScenario.listByCustomer", "painPoint.listByCustomer"] as const) {
  test(`overview retries ${procedure} without displaying an empty result or deleting saved modules`, async ({ page }) => {
    await loginProjectUser(page);
    const api = projectApi(page);
    const name = `虚构概览读取重试 ${procedure} ${Date.now()}`;
    const master = await api.customerGroup.createMaster.mutate({ name });
    const saved = await api.customer.createFromPack.mutate({
      name,
      slug: `fixture-overview-retry-${randomUUID()}`,
      customerGroupId: master.id,
      summary: "虚构客户的已整理拜访资料",
      data: {},
    });
    await api.pocScenario.create.mutate({
      customerId: saved.customerId,
      name: "虚构正式场景｜读取重试",
      goal: "失败重读后保留人工维护的验证目标",
    });
    await api.painPoint.create.mutate({
      customerId: saved.customerId,
      pain: "虚构正式痛点｜读取重试",
      impact: "失败重读后保留原模块内容",
    });
    const beforePocs = await api.pocScenario.listByCustomer.query({ customerId: saved.customerId });
    const beforePains = await api.painPoint.listByCustomer.query({ customerId: saved.customerId });

    // Keep other procedures in the same tRPC batch backed by their real responses.
    await page.route(`**/api/trpc/*${procedure}*`, async route => {
      expect(route.request().method()).toBe("GET");
      const response = await route.fetch();
      const results = await response.json();
      const paths = decodeURIComponent(new URL(route.request().url()).pathname)
        .split("/").pop()!.split(",");
      const index = paths.indexOf(procedure);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(results[index].error).toBeUndefined();
      results[index] = {
        error: { json: {
          message: "虚构客户模块读取失败",
          code: -32603,
          data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 503, path: procedure },
        } },
      };
      await route.fulfill({ response, json: results });
    }, { times: 1 });

    await page.goto(`/#/customers/profile?groupId=${master.id}`);
    const alert = page.getByRole("alert").filter({ hasText: "客户业务资料读取失败" });
    await expect(alert).toBeVisible();
    await expect(page.getByText("虚构客户的已整理拜访资料", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "客户累计承诺", exact: true })).toHaveText("暂无已采用承诺。");
    await expect(page.getByText("暂无已记录的 POC 场景", { exact: true })).toHaveCount(0);
    expect(await api.pocScenario.listByCustomer.query({ customerId: saved.customerId })).toEqual(beforePocs);
    expect(await api.painPoint.listByCustomer.query({ customerId: saved.customerId })).toEqual(beforePains);

    await page.getByRole("button", { name: "重新读取业务资料", exact: true }).click();
    await expect(alert).toHaveCount(0);
    const overview = page.locator(".customer-overview");
    await expect(overview.getByText("虚构正式场景｜读取重试", { exact: true })).toBeVisible();
    await expect(overview.getByText("虚构正式痛点｜读取重试", { exact: true })).toBeVisible();
    expect(await api.pocScenario.listByCustomer.query({ customerId: saved.customerId })).toEqual(beforePocs);
    expect(await api.painPoint.listByCustomer.query({ customerId: saved.customerId })).toEqual(beforePains);
  });
}

test("the header opens the latest visit and clears the older material selection", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `虚构最近拜访跳转 ${randomUUID()}`;
  const recentAt = Math.floor(Date.now() / 1000) - 60;
  const earlier = await api.customer.saveVisitMaterials.mutate({
    submissionId: randomUUID(), newCustomerName: name, visitNumber: 1,
    visitAt: recentAt - 86400, content: "较早一次拜访的原文",
  });
  const recent = await api.customer.saveVisitMaterials.mutate({
    submissionId: randomUUID(), customerGroupId: earlier.customerGroupId, visitNumber: 2,
    visitAt: recentAt, content: "最近一次拜访的原文",
  });
  await page.goto(`/#/customers/profile?groupId=${earlier.customerGroupId}&view=visits&visit=${earlier.slug}&materialBatch=1&materialVersion=1`);
  await expect(page.getByRole("button", { name: /第1次拜访/, pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "查看最近拜访", exact: true }).click();
  await expect(page.getByRole("button", { name: /第2次拜访/, pressed: true })).toBeVisible();
  const params = new URLSearchParams(new URL(page.url()).hash.split("?")[1]);
  expect(params.get("groupId")).toBe(String(earlier.customerGroupId));
  expect(params.get("visit")).toBe(recent.slug);
  expect(params.has("materialBatch")).toBe(false);
  expect(params.has("materialVersion")).toBe(false);
  await page.getByText("查看原文", { exact: true }).click();
  await expect(page.getByText("最近一次拜访的原文", { exact: true })).toBeVisible();
  await expect(page.getByText("较早一次拜访的原文", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: /第2次拜访/, pressed: true })).toBeVisible();
});

for (const width of [390, 375]) {
  test(`long master fields remain visible inside the header at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const industry = "Industry".repeat(12);
    const follower = "Follower".repeat(12);
    const master = await api.customerGroup.createMaster.mutate({
      name: `虚构长字段客户 ${randomUUID()}`, industry,
    });
    // Exercise long display text without changing shared fixture users or authorization fields.
    await page.route("**/api/trpc/*customerGroup.getMaster*", async route => {
      const response = await route.fetch();
      const results = await response.json();
      const paths = decodeURIComponent(new URL(route.request().url()).pathname).split("/").pop()!.split(",");
      const index = paths.indexOf("customerGroup.getMaster");
      expect(index).toBeGreaterThanOrEqual(0);
      expect(results[index].result.data.json.industry).toBe(industry);
      results[index].result.data.json.initialFollowerName = follower;
      await route.fulfill({ response, json: results });
    });
    await page.goto(`/#/customers/profile?groupId=${master.id}`);
    const header = page.locator('[aria-label="客户主档"]');
    for (const text of [industry, follower]) {
      const field = header.getByText(text, { exact: true });
      await expect(field).toBeVisible();
      expect(await field.evaluate(element => {
        const box = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        return element.scrollWidth <= element.clientWidth + 1 &&
          Array.from(range.getClientRects()).every(rect =>
            rect.left >= box.left - 1 && rect.right <= box.right + 1 &&
            rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 &&
            rect.left >= 0 && rect.right <= window.innerWidth);
      })).toBe(true);
    }
    await testInfo.attach(`customer-header-long-fields-${width}`, {
      body: await header.screenshot(), contentType: "image/png",
    });
  });
}

test("material read failure can be retried and another customer's visit cannot select its source", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const master = await api.customerGroup.createMaster.mutate({ name: `虚构资料重试 ${Date.now()}` });
  const own = await api.customer.saveVisitMaterials.mutate({ submissionId: randomUUID(), customerGroupId: master.id, content: "当前客户原文" });
  const other = await api.customer.saveVisitMaterials.mutate({ submissionId: randomUUID(), newCustomerName: `另一虚构客户 ${Date.now()}`, content: "另一客户原文" });
  const legacyReads: string[] = [];
  page.on("request", request => { if (request.url().includes("visitAnalysis.transcript")) legacyReads.push(request.url()); });
  await page.route("**/api/trpc/*customer.getVisitMaterials*", route => route.abort(), { times: 1 });
  await page.goto(`/#/customers/profile?groupId=${master.id}&view=visits&visit=${encodeURIComponent(other.slug)}`);
  await expect(page.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await page.getByText("查看原文", { exact: true }).click();
  await expect(page.getByText("当前客户原文", { exact: true })).toBeVisible();
  await expect(page.getByText("另一客户原文", { exact: true })).toHaveCount(0);
  const current = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(current?.visits.map(visit => visit.id)).toEqual([own.visitId]);
  expect(legacyReads).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`reads a generated-and-saved transcript from customer records at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await loginProjectUser(page);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    const api = projectApi(page);
    const name = `虚构生成保存客户 ${width} ${Date.now()}`;
    const original = "虚构生成保存原稿：保留完整正文。\n第二行含  两个空格、中文标点与𠮷字。";
    const saved = await api.customer.createFromPack.mutate({
      name, slug: `fixture-saved-pack-${randomUUID()}`, newCustomerGroupName: name,
      summary: "虚构已整理会议摘要", data: {}, transcriptText: original, transcriptSource: "paste",
    });
    expect(saved.analysisDisabled).toBe(true);
    expect(await api.customer.getVisitMaterials.query({ visitId: saved.customerId })).toBeNull();
    const writes: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && /\/api\/(ai\/|trpc\/)/.test(request.url())) writes.push(request.url());
    });
    await page.goto("/#/customers");
    await page.reload();
    await page.getByRole("textbox", { name: "搜索客户", exact: true }).fill(name);
    await page.getByRole("link", { name: new RegExp(name) }).click();
    await detailNavigation(page).getByRole("link", { name: "沟通记录", exact: true }).click();
    await expect(page.getByText("历史原稿（未登记材料版本）", { exact: true })).toBeVisible();
    await expect(page.getByText("未找到本次拜访的原文。", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/第 \d+ 版/)).toHaveCount(0);
    const expectOriginal = async () => {
      await page.getByText("查看原文", { exact: true }).click();
      const content = page.locator("details[open] p").filter({ hasText: "虚构生成保存原稿" });
      await expect(content).toBeVisible();
      expect(await content.textContent()).toBe(original);
    };
    await expectOriginal();
    await page.reload();
    await expectOriginal();
    await page.getByRole("button", { name: "查看本次会议分析", exact: true }).click();
    await page.getByRole("button", { name: "查看原始资料", exact: true }).click();
    await expectOriginal();
    // Earlier four-width overview evidence remains valid for the unchanged layout.
    // Capture the repaired source panel within the shared 4 MiB report budget.
    if (width === 390) await testInfo.attach("legacy-transcript-original", {
      body: await page.locator("details[open]").screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("legacy transcript failures remain errors and a second account cannot read the saved original", async ({ page, browser }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `虚构原稿错误与权限 ${Date.now()}`;
  const original = "虚构受保护的生成原稿，读取失败时不能被当成没有原文。";
  const saved = await api.customer.createFromPack.mutate({
    name, slug: `fixture-protected-pack-${randomUUID()}`, newCustomerGroupName: name,
    data: {}, transcriptText: original,
  });
  expect(saved.analysisDisabled).toBe(true);
  await page.route("**/api/trpc/*visitAnalysis.transcript*", route => route.abort(), { times: 1 });
  const path = `/#/customers/${saved.slug}?view=visits`;
  await page.goto(path);
  await expect(page.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
  await expect(page.getByText("未找到本次拜访的原文。", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await page.getByText("查看原文", { exact: true }).click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();

  const context = await browser.newContext();
  try {
    const viewer = await context.newPage();
    await loginProjectUser(viewer, "fixture-viewer");
    const legacyReads: string[] = [];
    viewer.on("request", request => { if (request.url().includes("visitAnalysis.transcript")) legacyReads.push(request.url()); });
    await viewer.goto(path);
    await expect(viewer.getByRole("alert")).toContainText("暂无该客户主档的查看权限");
    await expect(viewer.getByText(original, { exact: true })).toHaveCount(0);
    await expect(viewer.getByText("未找到本次拜访的原文。", { exact: true })).toHaveCount(0);
    await expect(viewer.getByText("查看原文", { exact: true })).toHaveCount(0);
    expect(legacyReads).toEqual([]);
    await expect(projectApi(viewer).visitAnalysis.transcript.query({ customerId: saved.customerId }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  } finally {
    await context.close();
  }
});

test("a separate session cannot open customer talk tracks via direct links", async ({ page, browser }) => {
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
    await expect(viewer.getByRole("alert")).toContainText("暂无该客户主档的查看权限");
    await expect(viewer.getByText("仅可查看的话术", { exact: true })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "编辑客户资料", exact: true })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "添加话术", exact: true })).toHaveCount(0);
    await expect(projectApi(viewer).aggregate.createTalkTrack.mutate({ customerId: visit.id, script: "未授权修改" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  } finally {
    await context.close();
  }
});
