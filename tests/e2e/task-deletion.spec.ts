import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Emit bounded failure evidence immediately: the enclosing CI process has a
// total time limit, so an end-of-suite report may not be produced after failure.
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    console.log("TASK_DELETE_FAILURE", JSON.stringify(info.errors.map(error => error.message)));
    console.log("TASK_DELETE_PAGE", (await page.locator("body").innerText().catch(() => "unavailable")).slice(-7000));
  }
});

async function setup(page: Page) {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1,
    ownerUserId: 2, name: "单条任务删除验收", businessType: "project" });
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  async function requirement(title: string) {
    const req = await api.requirement.create.mutate({ projectId, title, priority: "medium", expectedProjectVersion: await version() });
    await api.requirement.confirm.mutate({ requirementId: req.id, expectedVersion: req.version,
      expectedProjectVersion: await version(), confirmationNote: "合成验收" });
    return req;
  }
  const a = await requirement("删除任务的需求"), b = await requirement("保留的需求");
  const today = new Date().toISOString().slice(0, 10);
  const tasks = await api.projectPlan.createTasks.mutate({ projectId, expectedProjectVersion: await version(), tasks: [
    { title: "待删除任务", priority: "medium", requirementIds: [a.id], ownerUserId: 3, plannedStartDate: today, plannedEndDate: today },
    { title: "保留任务", priority: "medium", requirementIds: [b.id], plannedStartDate: today, plannedEndDate: today },
  ] });
  // Old browser-only deletion must no longer hide a server task.
  await page.evaluate(({ projectId, taskId }) => {
    localStorage.setItem(`fde:project-ui:v1:2:${projectId}`, JSON.stringify({ planning: {
      stages: {}, collaborators: {}, hiddenRequirements: [], hiddenTasks: [taskId], order: "desc",
    } }));
  }, { projectId, taskId: tasks[0].id });
  const url = `/#/projects/${projectId}`;
  await page.goto(url + "?tab=requirements");
  await page.getByRole("button", { name: "展开需求 " + a.title, exact: true }).click();
  return { api, projectId, version, a, b, tasks, url };
}

for (const width of [1440, 1024, 390, 375]) {
  test(`single task deletion persists across two accounts and planning at ${width}px`, async ({ page, browser }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    const f = await setup(page);
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 900 } });
    try {
      const member = await second.newPage();
      await loginProjectUser(member, "fixture-member");
      const errors: string[] = [];
      for (const p of [page, member]) {
        p.on("pageerror", e => errors.push(e.message));
        p.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      }
      await member.goto(f.url + "?tab=plan");
      await expect(member.getByRole("button", { name: /：待删除任务$/ }).first()).toBeVisible();
      const remove = page.getByRole("button", { name: "删除任务 待删除任务", exact: true });
      const dialog = page.getByRole("dialog", { name: "删除任务", exact: true });
      await remove.click();
      await expect(dialog).toContainText("待删除任务");
      await expect(dialog.getByRole("button", { name: "确认删除" })).toBeEnabled();
      await info.attach("删除确认-" + width, { body: await dialog.screenshot({ type: "jpeg", quality: 70 }), contentType: "image/jpeg" });
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await expect(remove).toBeVisible();
      await remove.click();
      await dialog.getByRole("button", { name: "确认删除", exact: true }).click();
      const card = page.locator("#fusion-req-" + f.a.id);
      await expect(card).toContainText("0项任务");
      await expect(card).toContainText("暂无任务");
      await expect(remove).toHaveCount(0);
      await page.reload();
      await page.getByRole("button", { name: "展开需求 " + f.a.title, exact: true }).click();
      await expect(page.locator("#fusion-req-" + f.a.id)).toContainText("0项任务");
      await member.reload();
      await expect(member.getByRole("button", { name: /：保留任务$/ }).first()).toBeVisible();
      await expect(member.getByRole("button", { name: /：待删除任务$/ })).toHaveCount(0);
      await member.getByRole("button", { name: "切换到项目日历" }).click();
      await expect(member.getByRole("button", { name: /：保留任务$/ }).first()).toBeVisible();
      await expect(member.getByRole("button", { name: /：待删除任务$/ })).toHaveCount(0);
      await member.goto(f.url + "?tab=requirements");
      await member.getByRole("button", { name: "展开需求 " + f.a.title, exact: true }).click();
      await expect(member.locator("#fusion-req-" + f.a.id)).toContainText("0项任务");
      await expect(member.locator(".p17-gantt-labels").getByRole("button", { name: f.b.title, exact: true })).toBeVisible();
      await member.goto(f.url + "?tab=overview");
      await expect(member.getByText("成员近况", { exact: true })).toBeVisible();
      await expect(member.locator(".fo-activity").filter({ hasText: "待删除任务" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await info.attach("删除后-" + width, { body: await page.screenshot({ type: "jpeg", quality: 70 }), contentType: "image/jpeg" });
      expect(errors).toEqual([]);
    } finally { await second.close(); }
  });
}

test("stale confirmation requires review; failure preserves task and lost response retries the original delete", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined }));
  const f = await setup(page);
  const remove = page.getByRole("button", { name: "删除任务 待删除任务", exact: true });
  const dialog = page.getByRole("dialog", { name: "删除任务", exact: true });
  await remove.click();
  await expect(dialog.getByRole("button", { name: "确认删除" })).toBeEnabled();
  await f.api.projectPlan.updateItem.mutate({ itemId: f.tasks[0].id, expectedVersion: f.tasks[0].version,
    expectedProjectVersion: await f.version(), notes: "他人更新" });
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("alert")).toContainText(/更新|变化/);
  await dialog.getByRole("button", { name: "重新核对" }).click();
  await expect(dialog.getByRole("button", { name: "确认删除" })).toBeEnabled();
  const requests: (string | null)[] = [];
  await page.route("**/api/trpc/projectPlan.deleteTask*", async route => {
    requests.push(route.request().postData());
    if (requests.length === 1) return route.abort("failed");
    const response = await route.fetch();
    if (requests.length === 2) await route.abort("failed");
    else await route.fulfill({ response });
  });
  const before = await f.version();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("button", { name: "重试原删除" })).toBeEnabled();
  expect(await f.version()).toBe(before);
  await dialog.getByRole("button", { name: "重试原删除" }).click();
  await expect(dialog.getByRole("button", { name: "重试原删除" })).toBeEnabled();
  expect(await f.version()).toBe(before + 1);
  await dialog.getByRole("button", { name: "重试原删除" }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toHaveLength(3);
  expect(new Set(requests).size).toBe(1);
  expect(await f.version()).toBe(before + 1);
  await expect(page.locator("#fusion-req-" + f.a.id)).toContainText("0项任务");
});


test("assigned and dated task moves before deletion, then its requirement can be deleted across accounts", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const f = await setup(page);
  await f.api.projectPlan.assignTask.mutate({ taskId: f.tasks[0].id, ownerUserId: 2,
    collaboratorIds: [3], expectedVersion: f.tasks[0].version, expectedProjectVersion: await f.version() });
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await f.api.projectPlan.updateItem.mutate({ itemId: f.tasks[0].id, expectedVersion: f.tasks[0].version + 1,
    expectedProjectVersion: await f.version(), plannedStartDate: today, plannedEndDate: tomorrow });
  const second = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const member = await second.newPage();
    await loginProjectUser(member, "fixture-member");
    await member.goto(f.url + "?tab=overview");
    await expect(member.getByText("正在协作：待删除任务").first()).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "展开需求 " + f.a.title, exact: true }).click();
    const a = page.locator("#fusion-req-" + f.a.id);
    await expect(a).toContainText("待删除任务");
    await expect(a.locator("[data-task-requirement]")).toHaveCount(0);
    const state = await f.api.projectPlan.taskRequirementState.query({ taskId: f.tasks[0].id });
    expect(state.requirementId).toBe(f.a.id);
    await f.api.projectPlan.linkRequirement.mutate({
      taskId: f.tasks[0].id, previousRequirementId: f.a.id, requirementId: f.b.id,
      expectedVersion: state.taskVersion, expectedProjectVersion: await f.version(),
    });
    await page.reload();
    await page.getByRole("button", { name: "展开需求 " + f.a.title, exact: true }).click();
    await expect(a).toContainText("0项任务");
    const moved = (await f.api.projectPlan.list.query({ projectId: f.projectId })).unassignedTasks.find(t => t.id === f.tasks[0].id)!;
    expect(moved).toMatchObject({ ownerUserId: 2, plannedStartDate: today, plannedEndDate: tomorrow });
    expect(moved.collaborators.map(person => person.userId)).toEqual([3]);
    expect(moved.requirements.map(requirement => requirement.id)).toEqual([f.b.id]);
    await page.getByRole("button", { name: "展开需求 " + f.b.title, exact: true }).click();
    const b = page.locator("#fusion-req-" + f.b.id);
    await expect(b).toContainText("2项任务");
    await b.getByRole("button", { name: "删除任务 待删除任务", exact: true }).click();
    await page.getByRole("dialog", { name: "删除任务", exact: true }).getByRole("button", { name: "确认删除" }).click();
    await expect(b).toContainText("1项任务");
    await expect(b.getByRole("button", { name: "删除任务 保留任务", exact: true })).toBeVisible();
    await member.reload();
    await expect(member.getByText("成员近况", { exact: true })).toBeVisible();
    await expect(member.locator(".fo-activity").filter({ hasText: "待删除任务" })).toHaveCount(0);
    await b.getByRole("button", { name: "删除需求 " + f.b.title, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "删除需求", exact: true });
    await expect(dialog).toContainText("及其下 1 项任务");
    await dialog.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(b).toHaveCount(0);
    await member.goto(f.url + "?tab=requirements");
    await expect(member.locator("#fusion-req-" + f.a.id)).toBeVisible();
    await expect(member.locator("#fusion-req-" + f.b.id)).toHaveCount(0);
    expect((await projectApi(member).projectPlan.list.query({ projectId: f.projectId })).unassignedTasks).toEqual([]);
    const history = await projectApi(member).projectPlan.eventHistory.query({ itemId: f.tasks[0].id });
    expect(history.filter(row => row.event.eventType === "deleted")).toHaveLength(1);
    expect(history.map(row => row.event.eventType)).toEqual(expect.arrayContaining(["assigned", "requirement_changed"]));
  } finally { await second.close(); }
});
