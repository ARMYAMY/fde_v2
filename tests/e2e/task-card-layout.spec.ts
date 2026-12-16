import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test("ordinary task rows fit their content and historical repairs remain reachable", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "任务卡片排版验收",
    customerGroupId: 1,
    ownerUserId: 2,
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  for (const userId of [3, 4]) {
    await api.project.addMember.mutate({
      projectId, userId, role: "developer", expectedProjectVersion: await version(),
    });
  }
  const req = await api.requirement.create.mutate({
    projectId, title: "排版检查", priority: "medium", expectedProjectVersion: await version(),
  });
  await api.requirement.confirm.mutate({
    requirementId: req.id, confirmationNote: "合成验收",
    expectedVersion: req.version, expectedProjectVersion: await version(),
  });
  const title = "长名称换行与多人协作".repeat(6);
  const notes = "第一行备注\n第二行备注\n" + "long-note".repeat(8);
  const [short, long] = await api.projectPlan.createTasks.mutate({
    projectId,
    expectedProjectVersion: await version(),
    tasks: [
      { title: "短任务", requirementIds: [req.id], ownerUserId: 2 },
      { title, requirementIds: [req.id], ownerUserId: 2, notes,
        plannedStartDate: "2028-01-01", plannedEndDate: "2028-01-02" },
    ],
  });
  await api.projectPlan.assignTask.mutate({
    taskId: long.id, ownerUserId: 2, collaboratorIds: [3, 4],
    expectedVersion: long.version, expectedProjectVersion: await version(),
  });
  const url = `/#/projects/${projectId}?tab=requirements&requirement=${req.id}`;
  await page.goto(url);
  const card = page.locator("#fusion-req-" + req.id);
  const rows = card.locator("[data-task-id]");
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText(title);
  await expect(rows.last()).toContainText(notes);
  await expect(rows.last()).toContainText("fixture-member");
  await expect(rows.last()).toContainText("fixture-viewer");
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width > 760 ? 900 : 844 });
    await expect(card.locator("[data-task-requirement]")).toHaveCount(0);
    const layout = await rows.evaluateAll(elements => elements.map(row => {
      const bounds = row.getBoundingClientRect();
      const cells = [...row.querySelectorAll<HTMLElement>(":scope > [data-label]")];
      return {
        height: bounds.height,
        columns: cells.map(cell => Math.round(cell.getBoundingClientRect().left)),
        fits: cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1 &&
          cell.scrollHeight <= cell.clientHeight + 1),
        bottomGap: bounds.bottom - Math.max(...cells.map(cell => cell.getBoundingClientRect().bottom)),
      };
    }));
    expect(layout[0].columns).toHaveLength(5);
    expect(layout[0].columns).toEqual(layout[1].columns);
    expect(layout[1].height).toBeGreaterThan(layout[0].height);
    for (const row of layout) {
      expect(row.fits).toBe(true);
      expect(row.bottomGap).toBeGreaterThanOrEqual(0);
      expect(row.bottomGap).toBeLessThan(20);
    }
    if (width > 760) {
      expect(new Set(layout[0].columns).size).toBe(5);
      const headings = await card.locator(".p15-task-head > span").evaluateAll(
        labels => labels.map(label => label.getBoundingClientRect().left)
      );
      expect(headings).toHaveLength(5);
      headings.forEach((left, i) =>
        expect(Math.abs(left - layout[0].columns[i])).toBeLessThan(3)
      );
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach("任务卡片-" + width, {
      body: await card.screenshot({ type: "jpeg", quality: 70 }),
      contentType: "image/jpeg",
    });
  }

  // The write API prohibits creating malformed links. Model the historical
  // reads only, leaving the synthetic database unchanged.
  const before = await version();
  await page.route("**/api/trpc/*projectPlan.list*", async route => {
    const response = await route.fetch();
    const results = await response.json();
    const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
    const plan = results[paths.indexOf("projectPlan.list")].result.data.json;
    plan.unassignedTasks.find((t: { id: number }) => t.id === short.id).requirements = [];
    await route.fulfill({ response, json: results });
  });
  await page.route("**/api/trpc/*projectPlan.taskRequirementState*", async route => {
    const response = await route.fetch();
    const results = await response.json();
    const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
    paths.forEach((path, i) => {
      if (path === "projectPlan.taskRequirementState") {
        Object.assign(results[i].result.data.json, { valid: false, requirementId: null, linkCount: 2 });
      }
    });
    await route.fulfill({ response, json: results });
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "待核对归属的历史任务" })).toBeVisible();
  await expect(page.locator(`[data-task-id="${short.id}"] [data-task-requirement]`)).toBeVisible();
  const mixed = card.locator(`[data-task-id="${long.id}"]`);
  await mixed.scrollIntoViewIfNeeded();
  await mixed.getByRole("button", { name: /^调整所属需求/ }).click();
  await expect(mixed.getByLabel("归属处理原因")).toBeVisible();
  await mixed.getByRole("button", { name: "收起", exact: true }).click();
  expect(await version()).toBe(before);
});
