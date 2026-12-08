import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function setup(page: Page) {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1,
    ownerUserId: 2, name: "状态备注合成验收", businessType: "project" });
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  const req = await api.requirement.create.mutate({ projectId, title: "状态备注合成需求",
    priority: "medium", expectedProjectVersion: await version() });
  await api.requirement.confirm.mutate({ requirementId: req.id, expectedVersion: req.version,
    expectedProjectVersion: await version(), confirmationNote: "合成验收" });
  const day = new Date().toISOString().slice(0, 10);
  const [task] = await api.projectPlan.createTasks.mutate({ projectId, expectedProjectVersion: await version(),
    tasks: [{ title: "状态备注合成任务", priority: "medium", requirementIds: [req.id], ownerUserId: 2,
      plannedStartDate: day, plannedEndDate: day, notes: "原备注" }] });
  await api.projectPlan.assignTask.mutate({ taskId: task.id, expectedVersion: task.version,
    expectedProjectVersion: await version(), ownerUserId: 2, collaboratorIds: [3] });
  const url = `/#/projects/${projectId}?tab=requirements&requirement=${req.id}`;
  await page.goto(url);
  const card = page.locator(`[data-task-id="${task.id}"]`);
  await expect(card).toBeVisible();
  const read = async () => {
    const plan = await api.projectPlan.list.query({ projectId });
    return [...plan.phases.flatMap(p => p.tasks), ...plan.unassignedTasks].find(t => t.id === task.id)!;
  };
  return { api, projectId, task, req, url, card, read, version };
}

// Run fault cases first so their existing per-test deadline can report before the suite budget.
test("oversize, failures, conflicts and lost responses retain or confirm the exact draft", async ({ page }) => {
  test.setTimeout(120_000);
  // Fail a stalled UI action promptly so the full runner can print its call log.
  page.setDefaultTimeout(10_000);
  console.log("STATUS_NOTES_CHECK setup");
  const f = await setup(page);
  const input = f.card.getByRole("textbox", { name: "任务备注" });
  const blur = () => page.getByRole("heading", { name: "项目需求", exact: true }).click();
  await f.card.getByRole("button", { name: "编辑备注：" + f.task.title }).click();
  const oversized = "完整草稿".repeat(1251);
  console.log("STATUS_NOTES_CHECK oversize");
  await input.fill(oversized); await blur();
  await expect(input).toHaveValue(oversized);
  await expect(f.card.getByRole("alert")).toContainText("5000");
  expect((await f.read()).notes).toBe("原备注");
  await input.fill("故障草稿");
  console.log("STATUS_NOTES_CHECK failed save");
  await page.route("**/api/trpc/projectPlan.updateItem*", route => route.abort());
  await blur();
  await expect(f.card.getByRole("alert")).toContainText("未能确认");
  await expect(input).toHaveValue("故障草稿");
  await page.unroute("**/api/trpc/projectPlan.updateItem*");
  console.log("STATUS_NOTES_CHECK retry failed save");
  await f.card.getByRole("button", { name: "核对后按最新版本重试" }).click();
  console.log("STATUS_NOTES_CHECK retry clicked");
  await expect(input).toHaveCount(0);
  console.log("STATUS_NOTES_CHECK retry editor closed");
  expect((await f.read()).notes).toBe("故障草稿");
  console.log("STATUS_NOTES_CHECK retry persisted");

  await f.card.getByRole("button", { name: "编辑备注：" + f.task.title }).click();
  console.log("STATUS_NOTES_CHECK conflict editor clicked");
  await input.fill("冲突草稿");
  console.log("STATUS_NOTES_CHECK conflict");
  const before = await f.read();
  await f.api.projectPlan.updateItem.mutate({ itemId: f.task.id, expectedVersion: before.version,
    expectedProjectVersion: await f.version(), notes: "其他人新备注" });
  await blur();
  await expect(f.card.getByRole("alert")).toContainText("记录已被更新");
  await expect(input).toHaveValue("冲突草稿");
  await expect(f.card).toContainText("已保存：其他人新备注");
  expect((await f.read()).notes).toBe("其他人新备注");
  console.log("STATUS_NOTES_CHECK retry conflict");
  await f.card.getByRole("button", { name: "核对后按最新版本重试" }).click();
  await expect(input).toHaveCount(0);

  await f.card.getByRole("button", { name: "编辑备注：" + f.task.title }).click();
  await input.fill("成功响应丢失");
  console.log("STATUS_NOTES_CHECK lost notes response");
  await page.route("**/api/trpc/projectPlan.updateItem*", async route => { await route.fetch(); await route.abort(); });
  await blur();
  await expect(input).toHaveCount(0);
  await expect(page.getByText("回读确认当前值已保存", { exact: true })).toBeVisible();
  expect((await f.read()).notes).toBe("成功响应丢失");
  await page.unroute("**/api/trpc/projectPlan.updateItem*");

  await f.card.getByRole("button", { name: "编辑状态：" + f.task.title }).click();
  console.log("STATUS_NOTES_CHECK blank blocker");
  await f.card.getByRole("combobox", { name: "任务状态" }).selectOption("blocked");
  const reason = f.card.getByRole("textbox", { name: "受阻原因" });
  await reason.fill("  "); await blur();
  await expect(f.card.getByRole("alert")).toContainText("请填写受阻原因");
  await reason.fill("丢失响应的受阻原因");
  console.log("STATUS_NOTES_CHECK lost status response");
  await page.route("**/api/trpc/projectPlan.changeTaskStatus*", async route => { await route.fetch(); await route.abort(); });
  await blur();
  await expect(reason).toHaveCount(0);
  expect(await f.read()).toMatchObject({ status: "blocked", blockerNote: "丢失响应的受阻原因", notes: "成功响应丢失" });
});


test("failed readback leaves the mounted draft intact and a rejected permission never reports success", async ({ page }) => {
  const f = await setup(page);
  await f.card.getByRole("button", { name: "编辑备注：" + f.task.title }).click();
  const input = f.card.getByRole("textbox", { name: "任务备注" });
  await input.fill("回读失败也保留的完整草稿");
  await page.route(/\/api\/trpc\/[^?]*projectPlan\.(updateItem|list)/, route => route.abort());
  await page.getByRole("heading", { name: "项目需求", exact: true }).click();
  await expect(f.card.getByRole("alert")).toContainText("未能确认");
  await expect(input).toHaveValue("回读失败也保留的完整草稿");
  await page.unroute(/\/api\/trpc\/[^?]*projectPlan\.(updateItem|list)/);
  await page.route("**/api/trpc/projectPlan.updateItem*", route => route.fulfill({ status: 403,
    contentType: "application/json", body: JSON.stringify([{ error: { json: { message: "无权限", code: -32003,
      data: { code: "FORBIDDEN", httpStatus: 403, path: "projectPlan.updateItem" } } } }]) }));
  await f.card.getByRole("button", { name: "核对后按最新版本重试" }).click();
  await expect(f.card.getByRole("alert")).toContainText("当前无保存权限");
  await expect(input).toHaveValue("回读失败也保留的完整草稿");
  expect((await f.read()).notes).toBe("原备注");
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`status and notes stay consistent across accounts and views at ${viewport.width}px`, async ({ page, browser }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const f = await setup(page);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport });
    try {
      const reader = await context.newPage();
      await loginProjectUser(reader, "fixture-member");
      const labels = { blocked: "受阻", in_progress: "进行中", done: "已完成", cancelled: "已取消", not_started: "未开始" };
      for (const status of ["blocked", "in_progress", "done", "in_progress", "cancelled", "not_started"] as const) {
        await page.goto(f.url);
        await f.card.getByRole("button", { name: "编辑状态：" + f.task.title }).click();
        await f.card.getByRole("combobox", { name: "任务状态" }).selectOption(status);
        if (status === "blocked") {
          await f.card.getByRole("textbox", { name: "受阻原因" }).fill("等待验收接口");
          await page.getByRole("heading", { name: "项目需求", exact: true }).click();
        }
        await expect(f.card.getByRole("combobox", { name: "任务状态" })).toHaveCount(0);
        expect(await f.read()).toMatchObject({ status, blockerNote: status === "blocked" ? "等待验收接口" : null });
        await reader.goto(f.url);
        await expect(reader.locator(".p17-gantt-bar").first()).toHaveAttribute("data-status", labels[status]);
        await reader.goto(`/#/projects/${f.projectId}?tab=plan`);
        await expect(reader.getByRole("progressbar", { name: "产品定位完成进度" })).toHaveAttribute("aria-valuenow", status === "done" ? "100" : "0");
        await expect(reader.getByRole("button", { name: new RegExp("：" + f.task.title + "$" ) }).first()).toBeVisible();
        await reader.getByRole("button", { name: "切换到项目日历" }).click();
        await expect(reader.getByRole("button", { name: new RegExp("：" + f.task.title + "$" ) }).first()).toBeVisible();
        await reader.goto(`/#/projects/${f.projectId}?tab=overview`);
        if (status === "blocked") {
          await expect(reader.locator(".fo-person.is-blocked")).toHaveCount(2);
          await expect(reader.locator(".fo-person.is-blocked").filter({ hasText: "正在协作：" })).toContainText("等待验收接口");
          await expect(reader.locator(".fo-person.is-blocked").filter({ hasText: "正在处理：" })).toContainText("等待验收接口");
        } else {
          await expect(reader.locator(".fo-person.is-blocked")).toHaveCount(0);
          if (status === "in_progress" || status === "not_started")
            await expect(reader.locator(".fo-person").filter({ hasText: "正在协作：" })).toContainText(f.task.title);
          else await expect(reader.locator(".fo-person").filter({ hasText: "正在协作：" })).toHaveCount(0);
        }
        expect((await f.read()).collaborators.map(person => person.userId)).toEqual([3]);
      }
      await page.goto(f.url);
      await f.card.getByRole("button", { name: "编辑备注：" + f.task.title }).click();
      await f.card.getByRole("textbox", { name: "任务备注" }).fill("跨账号保存的备注");
      await page.getByRole("heading", { name: "项目需求", exact: true }).click();
      await expect(f.card.getByRole("textbox", { name: "任务备注" })).toHaveCount(0);
      await reader.goto(f.url);
      await expect(reader.locator(".p32-task-note")).toContainText("跨账号保存的备注");
      await reader.reload();
      await expect(reader.locator(".p32-task-note")).toContainText("跨账号保存的备注");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
      await info.attach("状态备注-" + viewport.width, { body: await page.screenshot(), contentType: "image/png" });
    } finally { await context.close(); }
  });
}
