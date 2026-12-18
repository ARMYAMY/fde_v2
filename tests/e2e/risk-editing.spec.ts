import { test, expect } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440, 390])
  test(`disabled project owner is not a creation default at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await loginProjectUser(page, "fixture-admin");
    const api = projectApi(page);
    const owner = await api.userAdmin.createMember.mutate({ username: `risk-disabled-owner-${width}`, displayName: "停用负责人样例" });
    const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: owner.id, name: `停用负责人风险 ${width}`, businessType: "project" });
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: (await api.project.get.query({ projectId })).project.version });
    await api.userAdmin.disable.mutate({ id: owner.id });
    const detail = await api.project.get.query({ projectId });
    expect(detail.members.some(member => member.userId === owner.id)).toBe(true);
    expect(detail.members.some(member => member.userId === 1)).toBe(false);
    await page.goto(`/#/projects/${projectId}?tab=risks`);
    const requests: (string | null)[] = [];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    let defaultsReads = 0;
    await page.route("**/api/trpc/projectRisk.createDefaults*", async route => { defaultsReads++; await route.continue(); });
    // Match the mutation alone, not the createDefaults read endpoint.
    await page.route(/\/api\/trpc\/projectRisk\.create(?:\?|$)/, async route => {
      requests.push(route.request().postData());
      const response = await route.fetch();
      if (requests.length === 1) await route.abort("failed");
      else await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "新增风险", exact: true }).click();
    await expect(page.getByRole("button", { name: "重试新增风险", exact: true })).toBeVisible();
    // Eligibility changed after commit: replay must keep the original null owner.
    await api.userAdmin.enable.mutate({ id: owner.id });
    await page.getByRole("button", { name: "重试新增风险", exact: true }).click();
    await expect(page.getByRole("button", { name: "新增风险", exact: true })).toBeVisible();
    expect(defaultsReads).toBe(1);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toBe(requests[1]);
    const rows = await api.projectRisk.list.query({ projectId });
    expect(rows).toHaveLength(1);
    expect(rows[0].ownerUserId).toBeNull();
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.reload();
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("button", { name: `风险内容 ${rows[0].code}`, exact: true })).toHaveText("新风险");
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 900 } });
    try {
      const member = await second.newPage();
      member.on("pageerror", error => errors.push(error.message));
      member.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      await loginProjectUser(member, "fixture-member");
      await member.goto(`/#/projects/${projectId}?tab=risks`);
      await expect(member.getByRole("article")).toHaveCount(1);
      await expect(member.getByRole("article")).toContainText("新风险");
      expect(await projectApi(member).projectRisk.list.query({ projectId })).toEqual(rows);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
      await info.attach(`停用负责人新增-${width}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
    } finally { await second.close(); }
  });

for (const width of [1024, 375])
  test(`nonmember administrator creates and recovers lost risk response at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await loginProjectUser(page);
    const ownerApi = projectApi(page);
    const { id: projectId } = await ownerApi.project.create.mutate({ customerGroupId: 1, ownerUserId: 2, name: `管理员风险 ${width}`, businessType: "project" });
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 900 } });
    try {
      const admin = await second.newPage();
      admin.on("pageerror", error => errors.push(error.message));
      await loginProjectUser(admin, "fixture-admin");
      const api = projectApi(admin);
      const detail = await api.project.get.query({ projectId });
      expect(detail.members.some(member => member.userId === 1)).toBe(false);
      expect(detail.abilities.canManage).toBe(true);
      await admin.goto(`/#/projects/${projectId}?tab=risks`);
      const requests: (string | null)[] = [];
      await admin.route(/\/api\/trpc\/projectRisk\.create(?:\?|$)/, async route => {
        requests.push(route.request().postData());
        const response = await route.fetch();
        if (requests.length === 1) await route.abort("failed");
        else await route.fulfill({ response });
      });
      await admin.getByRole("button", { name: "新增风险", exact: true }).click();
      await admin.getByRole("button", { name: "重试新增风险", exact: true }).click();
      await expect(admin.getByRole("button", { name: "新增风险", exact: true })).toBeVisible();
      expect(requests).toHaveLength(2);
      expect(requests[0]).toBe(requests[1]);
      const rows = await api.projectRisk.list.query({ projectId });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ownerUserId: 2, createdBy: 1, description: "新风险" });
      // Intentional transport failure above is excluded from normal-flow diagnostics.
      admin.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      await admin.reload();
      await expect(admin.getByRole("article")).toHaveCount(1);
      await expect(admin.getByRole("button", { name: `风险内容 ${rows[0].code}`, exact: true })).toHaveText("新风险");
      await page.goto(`/#/projects/${projectId}?tab=risks`);
      await expect(page.getByRole("article")).toHaveCount(1);
      await expect(page.getByRole("button", { name: `风险内容 ${rows[0].code}`, exact: true })).toHaveText("新风险");
      expect((await ownerApi.projectRisk.list.query({ projectId }))).toEqual(rows);
      for (const current of [admin, page]) expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await info.attach(`管理员新增风险-${width}`, { body: await admin.screenshot({ animations: "disabled" }), contentType: "image/png" });
      expect(errors).toEqual([]);
    } finally { await second.close(); }
  });

for (const width of [1440, 390])
  test(`risk edit drafts, conflicts, replay and second account at ${width}px`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      customerGroupId: 1,
      ownerUserId: 2,
      name: `风险保存 ${width}`,
      businessType: "project",
    });
    const version = async () =>
      (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({
      projectId,
      userId: 3,
      role: "developer",
      expectedProjectVersion: await version(),
    });
    await page.goto(`/#/projects/${projectId}?tab=risks`);
    const requests: (string | null)[] = [];
    await page.route(/\/api\/trpc\/projectRisk\.create(?:\?|$)/, async route => {
      requests.push(route.request().postData());
      const response = await route.fetch();
      if (requests.length === 1) await route.abort("failed");
      else await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "新增风险", exact: true }).click();
    await page
      .getByRole("button", { name: "重试新增风险", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "新增风险", exact: true })
    ).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[0]).toBe(requests[1]);
    let rows = await api.projectRisk.list.query({ projectId });
    expect(rows).toHaveLength(1);
    const id = rows[0].id,
      label = `风险内容 ${rows[0].code}`;
    const card = page.getByRole("article");
    // A lost create response may already refresh the card before replay selects it.
    if (!(await page.getByRole("textbox", { name: label }).count()))
      await page.getByRole("button", { name: label }).click();
    const input = page.getByRole("textbox", { name: label });
    await input.fill("合成风险描述");
    await expect(card).not.toContainText(/上次核对|未保存草稿|\/5000 字/);
    await expect(card.getByRole("img", { name: "草稿未保存" })).toBeVisible();
    await info.attach(`risk-description-editor-${width}`, {
      body: await card.screenshot({ animations: "disabled" }), contentType: "image/png",
    });
    await input.fill(" " + "字".repeat(4499) + " ");
    await expect(card).not.toContainText("/5000 字");
    await input.fill("字".repeat(4500));
    await expect(card).toContainText("4500/5000 字");
    await input.fill(" ");
    await input.press("Enter");
    await expect(card.getByRole("alert")).toContainText("不能为空");
    await expect(input).toHaveValue(" ");
    await input.fill("x".repeat(5001));
    await expect(card).toContainText("5001/5000 字，已超限");
    await input.press("Enter");
    await expect(input).toHaveValue("x".repeat(5001));
    await expect(card.getByRole("alert")).toContainText("5000");
    await input.fill("我的未保存草稿");
    await api.projectRisk.update.mutate({
      riskId: id,
      expectedVersion: rows[0].version,
      description: "他人已保存",
      mitigation: "保留应对",
    });
    await input.press("Enter");
    await expect(card.getByRole("alert")).toContainText("更新");
    await expect(input).toHaveValue("我的未保存草稿");
    await card.getByRole("button", { name: "重新核对", exact: true }).click();
    await expect(card).toContainText("他人已保存");
    const updates: (string | null)[] = [];
    await page.route("**/api/trpc/projectRisk.update*", async route => {
      updates.push(route.request().postData());
      const response = await route.fetch();
      if (updates.length === 1) await route.abort("failed");
      else await route.fulfill({ response });
    });
    await card.getByRole("button", { name: "保存", exact: true }).click();
    await card.getByRole("button", { name: "重试原提交", exact: true }).click();
    await expect(page.getByRole("button", { name: label })).toHaveText(
      "我的未保存草稿"
    );
    expect(updates).toHaveLength(2);
    expect(updates[0]).toBe(updates[1]);
    await page.unroute("**/api/trpc/projectRisk.update*");
    // Deliberate aborts/conflict above generate expected network diagnostics.
    // The successful save/reload flow below must have no console errors.
    const consoleErrors: string[] = [];
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    await page
      .getByRole("button", { name: `风险程度 ${rows[0].code}`, exact: true })
      .click();
    await expect(card).not.toContainText("上次核对");
    await page
      .getByRole("combobox", { name: `风险程度 ${rows[0].code}`, exact: true })
      .selectOption("high");
    await expect(
      page.getByRole("button", {
        name: `风险程度 ${rows[0].code}`,
        exact: true,
      })
    ).toHaveText("高风险");
    const second = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: { width, height: 900 },
    });
    try {
      const member = await second.newPage();
      member.on("pageerror", error => pageErrors.push(error.message));
      member.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
      await loginProjectUser(member, "fixture-member");
      await member.goto(`/#/projects/${projectId}?tab=risks`);
      await expect(
        member.getByText("我的未保存草稿", { exact: true })
      ).toBeVisible();
      await expect(member.getByRole("button", { name: label })).toHaveCount(0);
      rows = await projectApi(member).projectRisk.list.query({ projectId });
      expect(rows[0]).toMatchObject({
        id,
        description: "我的未保存草稿",
        likelihood: "high",
        mitigation: "保留应对",
        ownerUserId: 2,
      });
      await page.reload();
      await expect(page.getByRole("button", { name: label })).toHaveText(
        "我的未保存草稿"
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
      ).toBe(true);
      await info.attach(`风险编辑-${width}`, {
        body: await page.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      });
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await second.close();
    }
  });
