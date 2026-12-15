import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440, 390]) {
  test(`task dates remain drafts until save and agree across time zones at ${width}px`, async ({ page, browser }, info) => {
    test.setTimeout(30_000);
    await page.setViewportSize({ width, height: 900 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      customerGroupId: 1, ownerUserId: 2, name: "日期验收-" + width, businessType: "project",
    });
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const req = await api.requirement.create.mutate({ projectId, title: "日期需求", priority: "medium", expectedProjectVersion: await version() });
    await api.requirement.confirm.mutate({ requirementId: req.id, expectedVersion: req.version,
      expectedProjectVersion: await version(), confirmationNote: "合成日期验收" });
    const [task] = await api.projectPlan.createTasks.mutate({ projectId, expectedProjectVersion: await version(),
      tasks: [{ title: "日期任务", requirementIds: [req.id], priority: "medium" }] });
    const read = async () => (await api.projectPlan.list.query({ projectId })).unassignedTasks.find(row => row.id === task.id)!;
    const url = "/#/projects/" + projectId;
    await page.goto(url + "?tab=requirements");
    const expand = page.getByRole("button", { name: "展开需求 " + req.title });
    await expand.click();
    const card = page.locator('[data-task-id="' + task.id + '"]');
    const edit = card.getByRole("button", { name: "编辑计划时间：日期任务" });
    const start = card.getByLabel("计划开始日期");
    const end = card.getByLabel("计划结束日期");
    // Use today's UTC calendar date so both planning views initially include the task.
    const today = new Date().toISOString().slice(0, 10);
    const [year, month, day] = today.split("-").map(Number);
    const longDate = year + "年" + month + "月" + day + "日";
    const dayIndex = Date.parse(today + "T00:00:00Z") / 86400000;
    await edit.click();
    await start.fill(today);
    expect((await read()).plannedStartDate).toBeNull();
    await start.press("Escape");
    expect((await read()).plannedStartDate).toBeNull();
    await edit.click();
    await start.fill(today);
    await edit.click();
    await expect(card.getByRole("alert")).toContainText("同时填写");
    expect((await read()).plannedStartDate).toBeNull();
    await end.fill(today);
    await edit.click();
    await expect(start).toHaveCount(0);
    await expect.poll(async () => (await read()).plannedEndDate).toBe(today);
    await expect(edit).toContainText(today);
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin,
      viewport: { width, height: 900 }, timezoneId: "America/Los_Angeles" });
    try {
      const member = await second.newPage();
      await loginProjectUser(member, "fixture-member");
      await member.goto(url + "?tab=requirements");
      const open = member.getByRole("button", { name: "展开需求 " + req.title });
      await open.click();
      await expect(member.getByRole("button", { name: "编辑计划时间：日期任务" })).toContainText(today);
      await expect(member.getByRole("button", { name: new RegExp(req.title + "，" + longDate + " 至 " + longDate) }).first()).toBeVisible();
      await member.goto(url + "?tab=plan");
      await expect(member.locator('[data-first-day="' + dayIndex + '"]').getByRole("button", { name: /：日期任务$/ })).toBeVisible();
      await member.getByRole("button", { name: "切换到项目日历" }).click();
      await expect(member.getByRole("button", { name: /：日期任务$/ }).first()).toBeVisible();
      // Keep an edit open while another member changes the saved pair.
      await edit.click();
      const latest = await read();
      await projectApi(member).projectPlan.updateItem.mutate({ itemId: task.id, expectedVersion: latest.version,
        expectedProjectVersion: await version(), plannedStartDate: "2028-02-28", plannedEndDate: "2028-02-29" });
      await start.fill("2028-03-01"); await end.fill("2028-03-02"); await edit.click();
      await expect(start).toHaveCount(0);
      await expect(edit).toContainText("2028-02-28");
      expect((await read()).plannedEndDate).toBe("2028-02-29");
      // A rejected network request leaves the authoritative saved range unchanged.
      await page.route("**/api/trpc/projectPlan.updateItem*", route => route.abort("failed"));
      await edit.click(); await start.fill(today); await end.fill(today); await edit.click();
      await expect(start).toHaveCount(0);
      await expect(edit).toContainText("2028-02-28");
      expect((await read()).plannedEndDate).toBe("2028-02-29");
      await page.unroute("**/api/trpc/projectPlan.updateItem*");
      // A server commit followed by a lost response must be reconciled by refetch.
      await page.route("**/api/trpc/projectPlan.updateItem*", async route => {
        await route.fetch(); await route.abort("failed");
      });
      await edit.click(); await start.fill(today); await end.fill(today); await edit.click();
      await expect(start).toHaveCount(0);
      await expect(edit).toContainText(today);
      expect((await read()).plannedEndDate).toBe(today);
      await page.unroute("**/api/trpc/projectPlan.updateItem*");
      await edit.click(); await start.fill(""); await end.fill(""); await edit.click();
      await expect(start).toHaveCount(0);
      await expect(edit).toContainText("设置计划时间");
      expect((await read()).plannedEndDate).toBeNull();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await info.attach("task-dates-" + width, { body: await card.screenshot({ type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
    } finally { await second.close(); }
  });
}

test("a second account reads people and dates after requirement reassignment", async ({ page, browser }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1, ownerUserId: 2, name: "人员排期归属联合验收", businessType: "project",
  });
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  const reqs = [];
  for (const title of ["原需求", "新需求"]) {
    const req = await api.requirement.create.mutate({ projectId, title, priority: "medium", expectedProjectVersion: await version() });
    await api.requirement.confirm.mutate({ requirementId: req.id, expectedVersion: req.version,
      expectedProjectVersion: await version(), confirmationNote: "合成联合验收" });
    reqs.push(req);
  }
  const [task] = await api.projectPlan.createTasks.mutate({ projectId, expectedProjectVersion: await version(),
    tasks: [{ title: "联合任务", priority: "medium", requirementIds: [reqs[0].id],
      plannedStartDate: "2028-02-28", plannedEndDate: "2028-02-29" }] });
  await api.projectPlan.assignTask.mutate({ taskId: task.id, ownerUserId: 3, collaboratorIds: [2],
    expectedVersion: task.version, expectedProjectVersion: await version() });
  const current = (await api.projectPlan.list.query({ projectId })).unassignedTasks.find(row => row.id === task.id)!;
  await api.projectPlan.linkRequirement.mutate({ taskId: task.id, requirementId: reqs[1].id,
    previousRequirementId: reqs[0].id, expectedVersion: current.version, expectedProjectVersion: await version() });
  const second = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const member = await second.newPage();
    await loginProjectUser(member, "fixture-member");
    const saved = (await projectApi(member).projectPlan.list.query({ projectId })).unassignedTasks.find(row => row.id === task.id)!;
    expect(saved).toMatchObject({ ownerUserId: 3, plannedStartDate: "2028-02-28", plannedEndDate: "2028-02-29" });
    expect(saved.collaborators.map(person => person.userId)).toEqual([2]);
    expect(saved.requirements.map(req => req.id)).toEqual([reqs[1].id]);
    await member.goto("/#/projects/" + projectId + "?tab=requirements");
    await member.getByRole("button", { name: "展开需求 新需求", exact: true }).click();
    await expect(member.getByRole("button", { name: "编辑计划时间：联合任务" })).toContainText("2028-02-29");
  } finally { await second.close(); }
});
